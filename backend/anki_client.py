"""AnkiConnect integration for both grammar/translation cards and vocab cards."""

from __future__ import annotations

import hashlib
import html
import json
import unicodedata
import urllib.error
import urllib.request
from typing import Any, Dict, List, Optional

TIMEOUT_SECONDS = 8

GRAMMAR_MODEL = "日语语法题"
GRAMMAR_FIELDS = [
    "题型",
    "题干",
    "原译",
    "选项",
    "答案",
    "解析",
    "语法点",
    "例句",
    "补充说明",
    "截图",
    "去重键",
]

VOCAB_MODEL = "日语生词卡"
VOCAB_FIELDS = [
    "单词",
    "读音",
    "词性",
    "释义",
    "例句",
    "语境说明",
    "去重键",
]

CARD_CSS = """
.card {
  width: min(100%, 46rem);
  margin: 0 auto;
  color: #202124;
  background: #fffdf8;
  font-family: "Hiragino Mincho ProN", "Yu Mincho", "Noto Serif CJK JP", serif;
  font-size: 1.08rem;
  line-height: 1.75;
  text-align: left;
}
.type {
  display: inline-block;
  margin-bottom: 1rem;
  padding: 0.12rem 0.7rem;
  border-radius: 999px;
  color: #5d4037;
  background: #f1e7dc;
  font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif;
  font-size: 0.82rem;
}
.stem, .options { margin: 0.7rem 0; font-size: 1.18rem; }
.translation-block {
  margin: 1rem 0;
  padding: 0.75rem 0.9rem;
  border-left: 4px solid #cdbba9;
  border-radius: 0 8px 8px 0;
  background: #f8f2eb;
}
.original { color: #4a4038; font-size: 1.08rem; }
.option {
  margin: 0.35rem 0;
  padding: 0.5rem 0.75rem;
  border: 1px solid #ddd3c8;
  border-radius: 8px;
  background: #fff;
}
hr#answer { margin: 1.4rem 0 1rem; border: 0; border-top: 1px solid #d8cfc5; }
.section { margin: 1rem 0; }
.label {
  margin-bottom: 0.18rem;
  color: #7b6655;
  font-family: -apple-system, BlinkMacSystemFont, "Hiragino Sans", sans-serif;
  font-size: 0.82rem;
  letter-spacing: 0.08em;
}
.answer { color: #8a3b12; font-size: 1.28rem; font-weight: 700; }
.word-head { font-size: 1.8rem; font-weight: 700; margin-bottom: 0.3rem; }
.reading { color: #7b6655; font-size: 1.05rem; margin-bottom: 0.6rem; }
.grammar, .examples { margin: 0.35rem 0 0; padding-left: 1.25rem; }
.notes { color: #5f6368; }
.nightMode .card { color: #eceff1; background: #202124; }
.nightMode .option { border-color: #4a4d50; background: #292a2d; }
.nightMode .translation-block { border-left-color: #8d735f; background: #2b2926; }
.nightMode .original { color: #e2d9d0; }
.nightMode .type { color: #ffccb3; background: #4b352b; }
.nightMode .label, .nightMode .notes, .nightMode .reading { color: #b0bec5; }
.nightMode .answer { color: #ffab76; }
"""

GRAMMAR_FRONT = """
<div class="question">
  {{#题型}}<div class="type">{{题型}}</div>{{/题型}}
  <div class="stem">{{题干}}</div>
  {{#原译}}
  <div class="translation-block">
    <div class="label">我的翻译</div>
    <div class="original">{{原译}}</div>
  </div>
  {{/原译}}
  {{#选项}}<div class="options">{{选项}}</div>{{/选项}}
</div>
"""

GRAMMAR_BACK = """
{{FrontSide}}
<hr id="answer">
<div class="section">
  <div class="label">修正译文 / 答案</div>
  <div class="answer">{{答案}}</div>
</div>
<div class="section">
  <div class="label">解析 / 纠错</div>
  <div>{{解析}}</div>
</div>
{{#语法点}}
<div class="section">
  <div class="label">语法点</div>
  <ul class="grammar">{{语法点}}</ul>
</div>
{{/语法点}}
{{#例句}}
<div class="section">
  <div class="label">例句</div>
  <ul class="examples">{{例句}}</ul>
</div>
{{/例句}}
{{#补充说明}}
<div class="section notes">
  <div class="label">补充说明</div>
  <div>{{补充说明}}</div>
</div>
{{/补充说明}}
"""

VOCAB_FRONT = """
<div class="question">
  {{#词性}}<div class="type">{{词性}}</div>{{/词性}}
  <div class="word-head">{{单词}}</div>
  {{#例句}}
  <div class="translation-block">
    <div class="label">出处例句</div>
    <div class="original">{{例句}}</div>
  </div>
  {{/例句}}
</div>
"""

VOCAB_BACK = """
{{FrontSide}}
<hr id="answer">
{{#读音}}<div class="reading">{{读音}}</div>{{/读音}}
<div class="section">
  <div class="label">释义</div>
  <div class="answer">{{释义}}</div>
</div>
{{#语境说明}}
<div class="section notes">
  <div class="label">语境说明</div>
  <div>{{语境说明}}</div>
</div>
{{/语境说明}}
"""


class AnkiError(RuntimeError):
    pass


class ConnectionFailure(AnkiError):
    pass


class DuplicateCard(AnkiError):
    def __init__(self, message: str, existing_ids: List[int]) -> None:
        super().__init__(message)
        self.existing_ids = existing_ids


def invoke(endpoint: str, action: str, **params: Any) -> Any:
    url = endpoint.rstrip("/")
    body = json.dumps(
        {"action": action, "version": 6, "params": params},
        ensure_ascii=False,
    ).encode("utf-8")
    request = urllib.request.Request(
        url,
        data=body,
        headers={"Content-Type": "application/json"},
        method="POST",
    )
    try:
        with urllib.request.urlopen(request, timeout=TIMEOUT_SECONDS) as response:
            payload = json.load(response)
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise ConnectionFailure(
            f"无法连接 AnkiConnect（{url}）。请打开 Anki 并确认 AnkiConnect 已启用。"
        ) from exc

    if payload.get("error"):
        raise AnkiError(f"AnkiConnect 返回错误：{payload['error']}")
    return payload.get("result")


def normalize_text(value: str) -> str:
    normalized = unicodedata.normalize("NFKC", value or "")
    return "".join(normalized.split()).casefold()


def rich_text(value: str) -> str:
    return html.escape((value or "").strip(), quote=False).replace("\n", "<br>")


def list_html(values: List[str], item_class: Optional[str] = None) -> str:
    items: List[str] = []
    for value in values:
        text = rich_text(str(value))
        if not text:
            continue
        if item_class:
            items.append(f'<div class="{item_class}">{text}</div>')
        else:
            items.append(f"<li>{text}</li>")
    return "".join(items)


def _parent_deck(deck_name: str) -> Optional[str]:
    if "::" in deck_name:
        return deck_name.split("::", 1)[0]
    return None


def status(endpoint: str, grammar_deck: str, vocab_deck: str) -> Dict[str, Any]:
    try:
        version = invoke(endpoint, "version")
        decks = set(invoke(endpoint, "deckNames"))
        models = set(invoke(endpoint, "modelNames"))
        return {
            "connected": True,
            "endpoint": endpoint,
            "version": version,
            "grammar_deck": grammar_deck,
            "grammar_deck_exists": grammar_deck in decks,
            "grammar_model_exists": GRAMMAR_MODEL in models,
            "vocab_deck": vocab_deck,
            "vocab_deck_exists": vocab_deck in decks,
            "vocab_model_exists": VOCAB_MODEL in models,
        }
    except AnkiError as exc:
        return {
            "connected": False,
            "endpoint": endpoint,
            "error": str(exc),
            "grammar_deck": grammar_deck,
            "grammar_deck_exists": False,
            "grammar_model_exists": False,
            "vocab_deck": vocab_deck,
            "vocab_deck_exists": False,
            "vocab_model_exists": False,
        }


def setup_decks(endpoint: str, grammar_deck: str, vocab_deck: str) -> Dict[str, Any]:
    decks = set(invoke(endpoint, "deckNames"))
    created_decks: List[str] = []
    to_create: List[str] = []
    for deck in (grammar_deck, vocab_deck):
        parent = _parent_deck(deck)
        if parent and parent not in to_create:
            to_create.append(parent)
        if deck not in to_create:
            to_create.append(deck)
    for deck in to_create:
        if deck not in decks:
            invoke(endpoint, "createDeck", deck=deck)
            created_decks.append(deck)

    models = set(invoke(endpoint, "modelNames"))
    created_models: List[str] = []
    if GRAMMAR_MODEL not in models:
        invoke(
            endpoint,
            "createModel",
            modelName=GRAMMAR_MODEL,
            inOrderFields=GRAMMAR_FIELDS,
            isCloze=False,
            css=CARD_CSS,
            cardTemplates=[
                {"Name": GRAMMAR_MODEL, "Front": GRAMMAR_FRONT, "Back": GRAMMAR_BACK}
            ],
        )
        created_models.append(GRAMMAR_MODEL)

    if VOCAB_MODEL not in models:
        invoke(
            endpoint,
            "createModel",
            modelName=VOCAB_MODEL,
            inOrderFields=VOCAB_FIELDS,
            isCloze=False,
            css=CARD_CSS,
            cardTemplates=[
                {"Name": VOCAB_MODEL, "Front": VOCAB_FRONT, "Back": VOCAB_BACK}
            ],
        )
        created_models.append(VOCAB_MODEL)

    return {
        "created_decks": created_decks,
        "created_models": created_models,
        **status(endpoint, grammar_deck, vocab_deck),
    }


def _grammar_duplicate_key(exercise: Dict[str, Any]) -> str:
    material = json.dumps(
        {
            "type": normalize_text(exercise.get("card_type", "翻译纠错")),
            "stem": normalize_text(exercise.get("stem", "")),
            "original_translation": normalize_text(exercise.get("original_translation", "")),
            "options": [normalize_text(str(x)) for x in (exercise.get("options") or [])],
            "answer": normalize_text(exercise.get("answer", "")),
        },
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def _grammar_note_spec(grammar_deck: str, exercise: Dict[str, Any]) -> Dict[str, Any]:
    dup_key = _grammar_duplicate_key(exercise)
    tags = ["日语语法", "精练台"]
    for t in exercise.get("tags") or []:
        clean = "_".join(str(t).strip().split())
        if clean and clean not in tags:
            tags.append(clean)
    examples = list(exercise.get("examples") or [])
    casual = (exercise.get("casual_jp") or "").strip()
    if casual and not any(casual in e for e in examples):
        examples.insert(0, f"口语：{casual}")
    return {
        "deckName": grammar_deck,
        "modelName": GRAMMAR_MODEL,
        "fields": {
            "题型": rich_text(exercise.get("card_type", "翻译纠错")),
            "题干": rich_text(exercise.get("stem", "")),
            "原译": rich_text(exercise.get("original_translation", "")),
            "选项": list_html(exercise.get("options") or [], "option"),
            "答案": rich_text(exercise.get("answer", "")),
            "解析": rich_text(exercise.get("explanation", "")),
            "语法点": list_html(exercise.get("grammar_points") or []),
            "例句": list_html(examples),
            "补充说明": rich_text(exercise.get("notes", "")),
            "截图": "",
            "去重键": dup_key,
        },
        "tags": tags,
        "options": {"allowDuplicate": True, "duplicateScope": "deck"},
    }


def preview_grammar_card(endpoint: str, grammar_deck: str, exercise: Dict[str, Any]) -> Dict[str, Any]:
    dup_key = _grammar_duplicate_key(exercise)
    dup_ids = list(invoke(endpoint, "findNotes", query=f'deck:"{grammar_deck}" "{dup_key}"'))
    spec = _grammar_note_spec(grammar_deck, exercise)
    can_add = invoke(endpoint, "canAddNotes", notes=[spec])[0]
    return {
        "duplicate_ids": dup_ids,
        "can_add": bool(can_add and not dup_ids),
        "deck": grammar_deck,
        "duplicate_key": dup_key,
    }


def add_grammar_card(endpoint: str, grammar_deck: str, exercise: Dict[str, Any]) -> Dict[str, Any]:
    dup_key = _grammar_duplicate_key(exercise)
    dup_ids = list(invoke(endpoint, "findNotes", query=f'deck:"{grammar_deck}" "{dup_key}"'))
    if dup_ids:
        raise DuplicateCard(
            f"牌组「{grammar_deck}」中已存在相同卡片（Note ID: {', '.join(map(str, dup_ids))}）。",
            dup_ids,
        )
    spec = _grammar_note_spec(grammar_deck, exercise)
    note_id = invoke(endpoint, "addNote", note=spec)
    return {"note_id": note_id, "deck": grammar_deck, "duplicate_key": dup_key}


def _vocab_duplicate_key(item: Dict[str, Any]) -> str:
    material = json.dumps(
        {
            "word": normalize_text(item.get("word", "")),
            "reading": normalize_text(item.get("reading", "")),
        },
        ensure_ascii=False,
        separators=(",", ":"),
    )
    return hashlib.sha256(material.encode("utf-8")).hexdigest()


def add_vocab_card(endpoint: str, vocab_deck: str, item: Dict[str, Any]) -> Dict[str, Any]:
    # Ensure vocab deck and model exist before adding
    decks = set(invoke(endpoint, "deckNames"))
    models = set(invoke(endpoint, "modelNames"))
    if vocab_deck not in decks or VOCAB_MODEL not in models:
        parent = _parent_deck(vocab_deck)
        if parent and parent not in decks:
            invoke(endpoint, "createDeck", deck=parent)
        if vocab_deck not in decks:
            invoke(endpoint, "createDeck", deck=vocab_deck)
        if VOCAB_MODEL not in models:
            invoke(
                endpoint,
                "createModel",
                modelName=VOCAB_MODEL,
                inOrderFields=VOCAB_FIELDS,
                isCloze=False,
                css=CARD_CSS,
                cardTemplates=[
                    {"Name": VOCAB_MODEL, "Front": VOCAB_FRONT, "Back": VOCAB_BACK}
                ],
            )

    dup_key = _vocab_duplicate_key(item)
    dup_ids = list(invoke(endpoint, "findNotes", query=f'deck:"{vocab_deck}" "{dup_key}"'))
    if dup_ids:
        raise DuplicateCard(
            f"生词「{item.get('word')}」已存在于「{vocab_deck}」（Note ID: {', '.join(map(str, dup_ids))}）。",
            dup_ids,
        )

    spec = {
        "deckName": vocab_deck,
        "modelName": VOCAB_MODEL,
        "fields": {
            "单词": rich_text(item.get("word", "")),
            "读音": rich_text(item.get("reading", "")),
            "词性": rich_text(item.get("pos", "")),
            "释义": rich_text(item.get("meaning", "")),
            "例句": rich_text(item.get("source_sentence", "")),
            "语境说明": rich_text(item.get("context_note", "")),
            "去重键": dup_key,
        },
        "tags": ["日语生词", "精练台"],
        "options": {"allowDuplicate": True, "duplicateScope": "deck"},
    }
    note_id = invoke(endpoint, "addNote", note=spec)
    return {"note_id": note_id, "deck": vocab_deck, "duplicate_key": dup_key}
