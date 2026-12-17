"""SQLite persistence layer for JP Study Studio."""

from __future__ import annotations

import json
import sqlite3
from datetime import datetime
from pathlib import Path
from typing import Any, Dict, List, Optional

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "data"
DB_PATH = DATA_DIR / "jp_study.db"

DEFAULT_SETTINGS: Dict[str, str] = {
    "provider": "gemini",
    "api_key": "",
    "base_url": "",
    "model": "gemini-2.5-flash",
    "anki_url": "http://127.0.0.1:8765",
    "grammar_deck": "日语::语法",
    "vocab_deck": "日语::生词",
    "default_level": "N3",
}


def get_conn() -> sqlite3.Connection:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(DB_PATH))
    conn.row_factory = sqlite3.Row
    return conn


def init_db() -> None:
    with get_conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS exercises (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at TEXT NOT NULL,
                mode TEXT NOT NULL DEFAULT 'manual',
                card_type TEXT NOT NULL DEFAULT '翻译纠错',
                stem TEXT NOT NULL,
                original_translation TEXT NOT NULL DEFAULT '',
                options_json TEXT NOT NULL DEFAULT '[]',
                answer TEXT NOT NULL,
                casual_jp TEXT NOT NULL DEFAULT '',
                explanation TEXT NOT NULL DEFAULT '',
                corrections_json TEXT NOT NULL DEFAULT '[]',
                grammar_points_json TEXT NOT NULL DEFAULT '[]',
                examples_json TEXT NOT NULL DEFAULT '[]',
                notes TEXT NOT NULL DEFAULT '',
                tags_json TEXT NOT NULL DEFAULT '[]',
                score INTEGER,
                is_favorite INTEGER NOT NULL DEFAULT 0,
                anki_note_id INTEGER,
                anki_synced_at TEXT
            );

            CREATE TABLE IF NOT EXISTS vocab (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at TEXT NOT NULL,
                word TEXT NOT NULL,
                reading TEXT NOT NULL DEFAULT '',
                pos TEXT NOT NULL DEFAULT '',
                meaning TEXT NOT NULL DEFAULT '',
                context_note TEXT NOT NULL DEFAULT '',
                source_sentence TEXT NOT NULL DEFAULT '',
                exercise_id INTEGER,
                anki_note_id INTEGER,
                anki_synced_at TEXT
            );
            """
        )
        # Safe migration for existing databases without score column
        cols = {row["name"] for row in conn.execute("PRAGMA table_info(exercises)").fetchall()}
        if "score" not in cols:
            conn.execute("ALTER TABLE exercises ADD COLUMN score INTEGER")

        for key, value in DEFAULT_SETTINGS.items():
            conn.execute(
                "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
                (key, value),
            )


def now_iso() -> str:
    return datetime.now().strftime("%Y-%m-%d %H:%M:%S")


def get_settings() -> Dict[str, str]:
    with get_conn() as conn:
        rows = conn.execute("SELECT key, value FROM settings").fetchall()
    result = dict(DEFAULT_SETTINGS)
    for row in rows:
        result[row["key"]] = row["value"]
    return result


def update_settings(updates: Dict[str, Any]) -> Dict[str, str]:
    with get_conn() as conn:
        for key, value in updates.items():
            if key in DEFAULT_SETTINGS and value is not None:
                conn.execute(
                    "INSERT INTO settings (key, value) VALUES (?, ?) "
                    "ON CONFLICT(key) DO UPDATE SET value = excluded.value",
                    (key, str(value).strip()),
                )
    return get_settings()


def _row_to_exercise(row: sqlite3.Row) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "created_at": row["created_at"],
        "mode": row["mode"],
        "card_type": row["card_type"],
        "stem": row["stem"],
        "original_translation": row["original_translation"],
        "options": json.loads(row["options_json"] or "[]"),
        "answer": row["answer"],
        "casual_jp": row["casual_jp"],
        "explanation": row["explanation"],
        "corrections": json.loads(row["corrections_json"] or "[]"),
        "grammar_points": json.loads(row["grammar_points_json"] or "[]"),
        "examples": json.loads(row["examples_json"] or "[]"),
        "notes": row["notes"],
        "tags": json.loads(row["tags_json"] or "[]"),
        "score": row["score"],
        "is_favorite": bool(row["is_favorite"]),
        "anki_note_id": row["anki_note_id"],
        "anki_synced_at": row["anki_synced_at"],
    }


def _parse_score(val: Any) -> Optional[int]:
    if val is None or val == "":
        return None
    try:
        n = int(round(float(val)))
        return max(0, min(100, n))
    except (ValueError, TypeError):
        return None


def create_exercise(data: Dict[str, Any]) -> Dict[str, Any]:
    created_at = now_iso()
    with get_conn() as conn:
        cur = conn.execute(
            """
            INSERT INTO exercises (
                created_at, mode, card_type, stem, original_translation,
                options_json, answer, casual_jp, explanation, corrections_json,
                grammar_points_json, examples_json, notes, tags_json, score, is_favorite
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                created_at,
                str(data.get("mode", "manual")),
                str(data.get("card_type", "翻译纠错")),
                str(data.get("stem", "")).strip(),
                str(data.get("original_translation", "")).strip(),
                json.dumps(data.get("options") or [], ensure_ascii=False),
                str(data.get("answer", "")).strip(),
                str(data.get("casual_jp", "")).strip(),
                str(data.get("explanation", "")).strip(),
                json.dumps(data.get("corrections") or [], ensure_ascii=False),
                json.dumps(data.get("grammar_points") or [], ensure_ascii=False),
                json.dumps(data.get("examples") or [], ensure_ascii=False),
                str(data.get("notes", "")).strip(),
                json.dumps(data.get("tags") or [], ensure_ascii=False),
                _parse_score(data.get("score")),
                1 if data.get("is_favorite") else 0,
            ),
        )
        ex_id = cur.lastrowid
        row = conn.execute("SELECT * FROM exercises WHERE id = ?", (ex_id,)).fetchone()
    return _row_to_exercise(row)


def get_exercise(ex_id: int) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM exercises WHERE id = ?", (ex_id,)).fetchone()
    return _row_to_exercise(row) if row else None


def list_exercises(fav_only: bool = False, query: str = "") -> List[Dict[str, Any]]:
    sql = "SELECT * FROM exercises"
    clauses: List[str] = []
    params: List[Any] = []
    if fav_only:
        clauses.append("is_favorite = 1")
    if query.strip():
        like = f"%{query.strip()}%"
        clauses.append(
            "(stem LIKE ? OR original_translation LIKE ? OR answer LIKE ? "
            "OR casual_jp LIKE ? OR grammar_points_json LIKE ? OR tags_json LIKE ?)"
        )
        params.extend([like] * 6)
    if clauses:
        sql += " WHERE " + " AND ".join(clauses)
    sql += " ORDER BY id DESC"
    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
    return [_row_to_exercise(r) for r in rows]


def update_exercise(ex_id: int, updates: Dict[str, Any]) -> Optional[Dict[str, Any]]:
    mapping = {
        "card_type": ("card_type", lambda v: str(v).strip()),
        "stem": ("stem", lambda v: str(v).strip()),
        "original_translation": ("original_translation", lambda v: str(v).strip()),
        "options": ("options_json", lambda v: json.dumps(v or [], ensure_ascii=False)),
        "answer": ("answer", lambda v: str(v).strip()),
        "casual_jp": ("casual_jp", lambda v: str(v).strip()),
        "explanation": ("explanation", lambda v: str(v).strip()),
        "corrections": ("corrections_json", lambda v: json.dumps(v or [], ensure_ascii=False)),
        "grammar_points": ("grammar_points_json", lambda v: json.dumps(v or [], ensure_ascii=False)),
        "examples": ("examples_json", lambda v: json.dumps(v or [], ensure_ascii=False)),
        "notes": ("notes", lambda v: str(v).strip()),
        "tags": ("tags_json", lambda v: json.dumps(v or [], ensure_ascii=False)),
        "score": ("score", _parse_score),
        "is_favorite": ("is_favorite", lambda v: 1 if v else 0),
        "anki_note_id": ("anki_note_id", lambda v: v),
        "anki_synced_at": ("anki_synced_at", lambda v: v),
    }
    sets: List[str] = []
    params: List[Any] = []
    for key, (col, transform) in mapping.items():
        if key in updates:
            sets.append(f"{col} = ?")
            params.append(transform(updates[key]))
    if not sets:
        return get_exercise(ex_id)
    params.append(ex_id)
    with get_conn() as conn:
        conn.execute(f"UPDATE exercises SET {', '.join(sets)} WHERE id = ?", params)
        row = conn.execute("SELECT * FROM exercises WHERE id = ?", (ex_id,)).fetchone()
    return _row_to_exercise(row) if row else None


def delete_exercise(ex_id: int) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM exercises WHERE id = ?", (ex_id,))
    return cur.rowcount > 0


def _row_to_vocab(row: sqlite3.Row) -> Dict[str, Any]:
    return {
        "id": row["id"],
        "created_at": row["created_at"],
        "word": row["word"],
        "reading": row["reading"],
        "pos": row["pos"],
        "meaning": row["meaning"],
        "context_note": row["context_note"],
        "source_sentence": row["source_sentence"],
        "exercise_id": row["exercise_id"],
        "anki_note_id": row["anki_note_id"],
        "anki_synced_at": row["anki_synced_at"],
    }


def list_vocab(query: str = "") -> List[Dict[str, Any]]:
    sql = "SELECT * FROM vocab"
    params: List[Any] = []
    if query.strip():
        like = f"%{query.strip()}%"
        sql += " WHERE word LIKE ? OR reading LIKE ? OR meaning LIKE ? OR source_sentence LIKE ?"
        params.extend([like] * 4)
    sql += " ORDER BY id DESC"
    with get_conn() as conn:
        rows = conn.execute(sql, params).fetchall()
    return [_row_to_vocab(r) for r in rows]


def get_vocab(vocab_id: int) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        row = conn.execute("SELECT * FROM vocab WHERE id = ?", (vocab_id,)).fetchone()
    return _row_to_vocab(row) if row else None


def create_vocab(data: Dict[str, Any]) -> Dict[str, Any]:
    word = str(data.get("word", "")).strip()
    if not word:
        raise ValueError("word 不能为空")
    with get_conn() as conn:
        existing = conn.execute(
            "SELECT * FROM vocab WHERE word = ? AND source_sentence = ?",
            (word, str(data.get("source_sentence", "")).strip()),
        ).fetchone()
        if existing:
            return _row_to_vocab(existing)
        cur = conn.execute(
            """
            INSERT INTO vocab (
                created_at, word, reading, pos, meaning,
                context_note, source_sentence, exercise_id
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                now_iso(),
                word,
                str(data.get("reading", "")).strip(),
                str(data.get("pos", "")).strip(),
                str(data.get("meaning", "")).strip(),
                str(data.get("context_note", "")).strip(),
                str(data.get("source_sentence", "")).strip(),
                data.get("exercise_id"),
            ),
        )
        row = conn.execute("SELECT * FROM vocab WHERE id = ?", (cur.lastrowid,)).fetchone()
    return _row_to_vocab(row)


def mark_vocab_synced(vocab_id: int, note_id: int) -> Optional[Dict[str, Any]]:
    with get_conn() as conn:
        conn.execute(
            "UPDATE vocab SET anki_note_id = ?, anki_synced_at = ? WHERE id = ?",
            (note_id, now_iso(), vocab_id),
        )
        row = conn.execute("SELECT * FROM vocab WHERE id = ?", (vocab_id,)).fetchone()
    return _row_to_vocab(row) if row else None


def delete_vocab(vocab_id: int) -> bool:
    with get_conn() as conn:
        cur = conn.execute("DELETE FROM vocab WHERE id = ?", (vocab_id,))
    return cur.rowcount > 0


def get_score_stats(days: Optional[int] = None) -> Dict[str, Any]:
    today_str = datetime.now().strftime("%Y-%m-%d")
    with get_conn() as conn:
        rows = conn.execute(
            "SELECT created_at, card_type, score FROM exercises ORDER BY created_at ASC, id ASC"
        ).fetchall()

    all_days = set()
    by_day: Dict[str, List[int]] = {}
    all_scores: List[int] = []
    for row in rows:
        day = str(row["created_at"])[:10]
        all_days.add(day)
        # Only translation correction cards count toward score stats & trend chart
        if row["card_type"] == "翻译纠错" and row["score"] is not None:
            sc = int(row["score"])
            all_scores.append(sc)
            by_day.setdefault(day, []).append(sc)

    series: List[Dict[str, Any]] = []
    running_sum = 0
    running_cnt = 0
    for day in sorted(by_day.keys()):
        day_scores = by_day[day]
        daily_avg = round(sum(day_scores) / len(day_scores), 1)
        running_sum += sum(day_scores)
        running_cnt += len(day_scores)
        cum_avg = round(running_sum / running_cnt, 1)
        series.append(
            {
                "date": day,
                "daily_avg": daily_avg,
                "cumulative_avg": cum_avg,
                "count": len(day_scores),
            }
        )

    if days and days > 0 and len(series) > days:
        filtered_series = series[-days:]
    else:
        filtered_series = series

    today_scores = by_day.get(today_str) or []
    today_score = round(sum(today_scores) / len(today_scores), 1) if today_scores else None
    overall_avg = round(sum(all_scores) / len(all_scores), 1) if all_scores else None
    latest_score = all_scores[-1] if all_scores else None
    best_score = max(all_scores) if all_scores else None

    return {
        "today": today_str,
        "today_score": today_score,
        "latest_score": latest_score,
        "overall_avg": overall_avg,
        "best_score": best_score,
        "total_scored": len(all_scores),
        "practice_days": len(all_days),
        "series": filtered_series,
    }
