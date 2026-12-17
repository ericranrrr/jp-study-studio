#!/usr/bin/env python3
"""Local HTTP server for JP Study Studio (serves REST API + static frontend)."""

from __future__ import annotations

import json
import mimetypes
import os
import re
import sys
import urllib.parse
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any, Dict, Optional, Tuple

sys.path.insert(0, str(Path(__file__).resolve().parent))

import ai_client
import anki_client
import db

ROOT_DIR = Path(__file__).resolve().parent.parent
FRONTEND_DIR = ROOT_DIR / "frontend"


def _mask_key(key: str) -> str:
    if not key:
        return ""
    if len(key) <= 8:
        return "*" * len(key)
    return f"{key[:4]}{'*' * (len(key) - 8)}{key[-4:]}"


class AppHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        # Compact server log
        sys.stderr.write(f"[jp-study] {self.address_string()} - {format % args}\n")

    def _send_json(self, data: Any, status: int = 200) -> None:
        raw = json.dumps(data, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def _send_error(self, message: str, status: int = 400, extra: Optional[Dict[str, Any]] = None) -> None:
        body: Dict[str, Any] = {"error": message}
        if extra:
            body.update(extra)
        self._send_json(body, status=status)

    def _read_json(self) -> Dict[str, Any]:
        length = int(self.headers.get("Content-Length", "0") or "0")
        if length <= 0:
            return {}
        raw = self.rfile.read(length)
        try:
            return json.loads(raw.decode("utf-8"))
        except json.JSONDecodeError as exc:
            raise ValueError(f"请求体 JSON 无效：{exc}") from exc

    def _serve_static(self, req_path: str) -> None:
        rel = req_path.lstrip("/") or "index.html"
        target = (FRONTEND_DIR / rel).resolve()
        if not str(target).startswith(str(FRONTEND_DIR.resolve())) or not target.is_file():
            target = FRONTEND_DIR / "index.html"
        if not target.is_file():
            self._send_error("Frontend not found", 404)
            return
        content = target.read_bytes()
        mime, _ = mimetypes.guess_type(str(target))
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", f"{mime or 'application/octet-stream'}; charset=utf-8")
        self.send_header("Content-Length", str(len(content)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(content)

    def _parse_url(self) -> Tuple[str, Dict[str, str]]:
        parsed = urllib.parse.urlparse(self.path)
        qs = {k: v[0] for k, v in urllib.parse.parse_qs(parsed.query).items()}
        return parsed.path, qs

    def do_GET(self) -> None:
        path, qs = self._parse_url()
        try:
            if path == "/api/health":
                self._send_json({"ok": True})
            elif path == "/api/settings":
                s = db.get_settings()
                self._send_json(
                    {
                        **s,
                        "api_key": "",
                        "api_key_masked": _mask_key(s.get("api_key", "")),
                        "has_api_key": bool(s.get("api_key")),
                    }
                )
            elif path == "/api/anki/status":
                s = db.get_settings()
                self._send_json(
                    anki_client.status(s["anki_url"], s["grammar_deck"], s["vocab_deck"])
                )
            elif path == "/api/exercises":
                fav_only = qs.get("fav") in ("1", "true", "yes")
                items = db.list_exercises(fav_only=fav_only, query=qs.get("q", ""))
                self._send_json({"items": items})
            elif path == "/api/vocab":
                items = db.list_vocab(query=qs.get("q", ""))
                self._send_json({"items": items})
            elif path == "/api/stats":
                days = int(qs["days"]) if qs.get("days", "").isdigit() else None
                self._send_json(db.get_score_stats(days=days))
            elif not path.startswith("/api/"):
                self._serve_static(path)
            else:
                self._send_error("Not found", 404)
        except Exception as exc:
            self._send_error(str(exc), 500)

    def do_POST(self) -> None:
        path, _ = self._parse_url()
        try:
            body = self._read_json()

            if path == "/api/ai/test":
                s = db.get_settings()
                # Allow testing unsaved settings from form if provided
                merged = dict(s)
                for k in ("provider", "base_url", "model"):
                    if body.get(k) is not None:
                        merged[k] = str(body[k]).strip()
                if body.get("api_key"):
                    merged["api_key"] = str(body["api_key"]).strip()
                self._send_json(ai_client.test_connection(merged))

            elif path == "/api/ai/models":
                s = db.get_settings()
                merged = dict(s)
                for k in ("provider", "base_url"):
                    if body.get(k) is not None:
                        merged[k] = str(body[k]).strip()
                if body.get("api_key"):
                    merged["api_key"] = str(body["api_key"]).strip()
                self._send_json({"models": ai_client.list_models(merged)})

            elif path == "/api/ai/correct":
                stem = str(body.get("stem", "")).strip()
                orig = str(body.get("original_translation", "")).strip()
                if not stem or not orig:
                    self._send_error("请输入中文原文和你的日语译文。", 400)
                    return
                s = db.get_settings()
                res = ai_client.correct_translation(s, stem, orig)
                res["mode"] = "manual"
                res.setdefault("stem", stem)
                res.setdefault("original_translation", orig)
                saved = db.create_exercise(res)
                self._send_json({"exercise": saved})

            elif path == "/api/ai/screenshot":
                data_url = str(body.get("image", "")).strip()
                if not data_url:
                    self._send_error("请先粘贴或选择一张截图。", 400)
                    return
                mime = "image/png"
                b64 = data_url
                match = re.match(r"^data:([^;]+);base64,(.+)$", data_url, re.DOTALL)
                if match:
                    mime, b64 = match.group(1), match.group(2)
                s = db.get_settings()
                res = ai_client.analyze_screenshot(s, b64, mime, str(body.get("hint", "")))
                res["mode"] = "screenshot"
                saved = db.create_exercise(res)
                self._send_json({"exercise": saved})

            elif path == "/api/ai/lookup":
                word = str(body.get("word", "")).strip()
                sentence = str(body.get("sentence", "")).strip()
                if not word:
                    self._send_error("未选中要查询的词。", 400)
                    return
                s = db.get_settings()
                res = ai_client.lookup_word(s, word, sentence)
                self._send_json(res)

            elif path == "/api/ai/daily":
                s = db.get_settings()
                level = str(body.get("level") or s.get("default_level") or "N3").strip()
                quiz_type = str(body.get("quiz_type") or "choice").strip()
                res = ai_client.generate_daily_quiz(s, level=level, quiz_type=quiz_type)
                self._send_json(res)

            elif path == "/api/exercises":
                saved = db.create_exercise(body)
                self._send_json({"exercise": saved}, 201)

            elif path == "/api/vocab":
                saved = db.create_vocab(body)
                self._send_json({"item": saved}, 201)

            elif path == "/api/anki/setup":
                s = db.get_settings()
                res = anki_client.setup_decks(s["anki_url"], s["grammar_deck"], s["vocab_deck"])
                self._send_json(res)

            elif path == "/api/anki/preview":
                s = db.get_settings()
                res = anki_client.preview_grammar_card(s["anki_url"], s["grammar_deck"], body)
                self._send_json(res)

            elif re.match(r"^/api/anki/import-exercise/(\d+)$", path):
                ex_id = int(path.rsplit("/", 1)[-1])
                ex = db.get_exercise(ex_id)
                if not ex:
                    self._send_error("未找到该练习记录。", 404)
                    return
                s = db.get_settings()
                res = anki_client.add_grammar_card(s["anki_url"], s["grammar_deck"], ex)
                updated = db.update_exercise(
                    ex_id,
                    {"anki_note_id": res["note_id"], "anki_synced_at": db.now_iso()},
                )
                self._send_json({"result": res, "exercise": updated})

            elif re.match(r"^/api/anki/import-vocab/(\d+)$", path):
                vid = int(path.rsplit("/", 1)[-1])
                item = db.get_vocab(vid)
                if not item:
                    self._send_error("未找到该生词。", 404)
                    return
                s = db.get_settings()
                res = anki_client.add_vocab_card(s["anki_url"], s["vocab_deck"], item)
                updated = db.mark_vocab_synced(vid, res["note_id"])
                self._send_json({"result": res, "item": updated})

            elif path == "/api/anki/import-vocab-batch":
                s = db.get_settings()
                items = [v for v in db.list_vocab() if not v.get("anki_note_id")]
                imported = 0
                skipped = 0
                errors = []
                for item in items:
                    try:
                        res = anki_client.add_vocab_card(s["anki_url"], s["vocab_deck"], item)
                        db.mark_vocab_synced(item["id"], res["note_id"])
                        imported += 1
                    except anki_client.DuplicateCard as exc:
                        if exc.existing_ids:
                            db.mark_vocab_synced(item["id"], exc.existing_ids[0])
                        skipped += 1
                    except anki_client.AnkiError as exc:
                        errors.append(str(exc))
                        break
                self._send_json({"imported": imported, "skipped": skipped, "errors": errors})
            else:
                self._send_error("Not found", 404)
        except anki_client.DuplicateCard as exc:
            self._send_error(str(exc), 409, {"existing_ids": exc.existing_ids})
        except (ai_client.AIError, anki_client.AnkiError, ValueError) as exc:
            self._send_error(str(exc), 400)
        except Exception as exc:
            self._send_error(str(exc), 500)

    def do_PUT(self) -> None:
        path, _ = self._parse_url()
        try:
            body = self._read_json()
            if path == "/api/settings":
                # Do not wipe api_key if user left the input blank
                if not body.get("api_key"):
                    body.pop("api_key", None)
                s = db.update_settings(body)
                self._send_json(
                    {
                        **s,
                        "api_key": "",
                        "api_key_masked": _mask_key(s.get("api_key", "")),
                        "has_api_key": bool(s.get("api_key")),
                    }
                )
            else:
                self._send_error("Not found", 404)
        except Exception as exc:
            self._send_error(str(exc), 400)

    def do_PATCH(self) -> None:
        path, _ = self._parse_url()
        try:
            body = self._read_json()
            if re.match(r"^/api/exercises/(\d+)$", path):
                ex_id = int(path.rsplit("/", 1)[-1])
                updated = db.update_exercise(ex_id, body)
                if not updated:
                    self._send_error("未找到该记录。", 404)
                    return
                self._send_json({"exercise": updated})
            else:
                self._send_error("Not found", 404)
        except Exception as exc:
            self._send_error(str(exc), 400)

    def do_DELETE(self) -> None:
        path, _ = self._parse_url()
        try:
            if re.match(r"^/api/exercises/(\d+)$", path):
                ex_id = int(path.rsplit("/", 1)[-1])
                db.delete_exercise(ex_id)
                self._send_json({"ok": True})
            elif re.match(r"^/api/vocab/(\d+)$", path):
                vid = int(path.rsplit("/", 1)[-1])
                db.delete_vocab(vid)
                self._send_json({"ok": True})
            else:
                self._send_error("Not found", 404)
        except Exception as exc:
            self._send_error(str(exc), 400)


def main() -> None:
    db.init_db()
    port = int(os.environ.get("PORT", "8787"))
    server = ThreadingHTTPServer(("127.0.0.1", port), AppHandler)
    print(f"日语精练台已启动：http://127.0.0.1:{port}", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == "__main__":
    main()
