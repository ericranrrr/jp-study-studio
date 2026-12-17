"""Multi-provider AI client (Gemini native, OpenAI-compatible, Claude) using stdlib only."""

from __future__ import annotations

import json
import re
import time
import urllib.error
import urllib.parse
import urllib.request
from typing import Any, Dict, List, Optional

TIMEOUT_SECONDS = 60


class AIError(RuntimeError):
    pass


def _extract_json(text: str) -> Dict[str, Any]:
    cleaned = text.strip()
    if cleaned.startswith("```"):
        cleaned = re.sub(r"^```(?:json)?\s*", "", cleaned)
        cleaned = re.sub(r"\s*```$", "", cleaned)
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        match = re.search(r"\{[\s\S]*\}", cleaned)
        if match:
            try:
                return json.loads(match.group(0))
            except json.JSONDecodeError as exc:
                raise AIError(f"AI 返回的 JSON 无法解析：{exc}\n原始输出：{text[:300]}") from exc
        raise AIError(f"AI 返回内容不是有效 JSON：\n{text[:300]}")


def _post_json(url: str, headers: Dict[str, str], payload: Dict[str, Any]) -> Dict[str, Any]:
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=TIMEOUT_SECONDS) as resp:
            return json.loads(resp.read().decode("utf-8"))
    except urllib.error.HTTPError as exc:
        err_body = exc.read().decode("utf-8", errors="replace")
        raise AIError(f"AI 接口返回 HTTP {exc.code}：{err_body[:400]}") from exc
    except (urllib.error.URLError, TimeoutError, OSError) as exc:
        raise AIError(f"无法连接 AI 接口：{exc}") from exc


def call_ai(
    settings: Dict[str, str],
    system_prompt: str,
    user_prompt: str,
    image_base64: Optional[str] = None,
    image_mime: str = "image/png",
    expect_json: bool = True,
) -> Any:
    provider = (settings.get("provider") or "gemini").strip().lower()
    api_key = (settings.get("api_key") or "").strip()
    model = (settings.get("model") or "").strip()
    base_url = (settings.get("base_url") or "").strip().rstrip("/")

    if not api_key:
        raise AIError("请先在「设置」页填写 API Key。")
    if not model:
        raise AIError("请先在「设置」页填写模型名称。")

    if provider in ("gemini", "vertex"):
        is_vertex = provider == "vertex" or api_key.startswith("AQ.")
        encoded_model = urllib.parse.quote(model, safe="")
        if is_vertex:
            host = base_url or "https://aiplatform.googleapis.com"
            url = f"{host}/v1/publishers/google/models/{encoded_model}:generateContent"
        else:
            host = base_url or "https://generativelanguage.googleapis.com"
            url = f"{host}/v1beta/models/{encoded_model}:generateContent"
        parts: List[Dict[str, Any]] = [{"text": user_prompt}]
        if image_base64:
            parts.append({"inlineData": {"mimeType": image_mime, "data": image_base64}})
        gen_config: Dict[str, Any] = {"temperature": 0.4}
        if expect_json:
            gen_config["responseMimeType"] = "application/json"
        payload = {
            "systemInstruction": {"parts": [{"text": system_prompt}]},
            "contents": [{"role": "user", "parts": parts}],
            "generationConfig": gen_config,
        }
        headers = {
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        }
        resp = _post_json(url, headers, payload)
        candidates = resp.get("candidates") or []
        if not candidates:
            raise AIError(f"Gemini 未返回结果：{json.dumps(resp, ensure_ascii=False)[:300]}")
        text_parts = [
            p.get("text", "")
            for p in (candidates[0].get("content", {}).get("parts") or [])
            if "text" in p
        ]
        text = "".join(text_parts)

    elif provider == "openai":
        host = base_url or "https://api.openai.com/v1"
        url = f"{host}/chat/completions"
        if image_base64:
            user_content: Any = [
                {"type": "text", "text": user_prompt},
                {
                    "type": "image_url",
                    "image_url": {"url": f"data:{image_mime};base64,{image_base64}"},
                },
            ]
        else:
            user_content = user_prompt
        payload = {
            "model": model,
            "temperature": 0.4,
            "messages": [
                {"role": "system", "content": system_prompt},
                {"role": "user", "content": user_content},
            ],
        }
        headers = {
            "Content-Type": "application/json",
            "Authorization": f"Bearer {api_key}",
        }
        resp = _post_json(url, headers, payload)
        choices = resp.get("choices") or []
        if not choices:
            raise AIError(f"接口未返回结果：{json.dumps(resp, ensure_ascii=False)[:300]}")
        text = choices[0].get("message", {}).get("content", "")

    elif provider == "claude":
        host = base_url or "https://api.anthropic.com"
        url = f"{host}/v1/messages"
        content_blocks: List[Dict[str, Any]] = []
        if image_base64:
            content_blocks.append(
                {
                    "type": "image",
                    "source": {
                        "type": "base64",
                        "media_type": image_mime,
                        "data": image_base64,
                    },
                }
            )
        content_blocks.append({"type": "text", "text": user_prompt})
        payload = {
            "model": model,
            "max_tokens": 2048,
            "system": system_prompt,
            "messages": [{"role": "user", "content": content_blocks}],
        }
        headers = {
            "Content-Type": "application/json",
            "x-api-key": api_key,
            "anthropic-version": "2023-06-01",
        }
        resp = _post_json(url, headers, payload)
        blocks = resp.get("content") or []
        text = "".join(b.get("text", "") for b in blocks if b.get("type") == "text")
    else:
        raise AIError(f"不支持的 AI 服务商：{provider}")

    return _extract_json(text) if expect_json else text


def test_connection(settings: Dict[str, str]) -> Dict[str, Any]:
    start = time.time()
    result = call_ai(
        settings,
        system_prompt="Return a short JSON object confirming connectivity.",
        user_prompt='Reply with {"ok": true, "message": "连接成功"}',
        expect_json=True,
    )
    elapsed_ms = int((time.time() - start) * 1000)
    return {"ok": True, "elapsed_ms": elapsed_ms, "reply": result}


def list_models(settings: Dict[str, str]) -> List[str]:
    provider = (settings.get("provider") or "gemini").strip().lower()
    api_key = (settings.get("api_key") or "").strip()
    base_url = (settings.get("base_url") or "").strip().rstrip("/")
    if not api_key:
        raise AIError("请先填写 API Key。")
    if provider == "openai":
        host = base_url or "https://api.openai.com/v1"
        url = f"{host}/models"
        req = urllib.request.Request(
            url,
            headers={"Authorization": f"Bearer {api_key}"},
            method="GET",
        )
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as exc:
            err_body = exc.read().decode("utf-8", errors="replace")
            raise AIError(f"获取模型列表失败 HTTP {exc.code}：{err_body[:300]}") from exc
        except (urllib.error.URLError, TimeoutError, OSError) as exc:
            raise AIError(f"无法连接接口：{exc}") from exc
        return sorted([m.get("id", "") for m in (payload.get("data") or []) if m.get("id")])
    elif provider == "gemini":
        if api_key.startswith("AQ."):
            return ["gemini-2.5-flash", "gemini-2.5-pro", "gemini-2.0-flash"]
        host = base_url or "https://generativelanguage.googleapis.com"
        url = f"{host}/v1beta/models"
        req = urllib.request.Request(url, headers={"x-goog-api-key": api_key}, method="GET")
        try:
            with urllib.request.urlopen(req, timeout=20) as resp:
                payload = json.loads(resp.read().decode("utf-8"))
        except Exception as exc:
            raise AIError(f"获取 Gemini 模型列表失败：{exc}") from exc
        names = []
        for m in payload.get("models") or []:
            if "generateContent" in (m.get("supportedGenerationMethods") or []):
                names.append(m.get("name", "").replace("models/", ""))
        return sorted(n for n in names if n)
    return ["claude-3-5-sonnet-latest", "claude-3-5-haiku-latest"]


CORRECTION_SYSTEM = """你是专业的日语教学老师，擅长帮中文母语学习者批改日语翻译并制作 Anki 卡片。
请严格返回合法 JSON，不要输出任何额外文字。字段要求：
{
  "card_type": "翻译纠错",
  "stem": "中文原文",
  "original_translation": "用户的原始日语翻译",
  "answer": "自然、准确的标准日语译文",
  "casual_jp": "更地道、日常对话风格的日语口语表达",
  "score": 82,
  "corrections": [
    {"original": "原译中的问题片段", "revised": "修改后的表达", "reason": "简明中文原因（如助词、自他动词、时态、词义辨析）"}
  ],
  "explanation": "用①②③编号总结各处修改要点，方便写入 Anki 背面",
  "grammar_points": ["语法点1：简明中文说明", "语法点2：简明中文说明"],
  "examples": ["口语例句或另一种说法", "礼貌体/书面体例句"],
  "notes": "可选补充说明，没有则为空字符串",
  "tags": ["今日一句话"]
}
评分标准（score，0-100 整数）：综合语义准确度、语法正确性与表达自然度客观打分（90+ 几乎地道无误；75-89 大意清楚有少量语法或选词瑕疵；60-74 基本可读但有多处错误；60 以下漏译或严重语法错误）。"""


def correct_translation(
    settings: Dict[str, str], stem: str, original_translation: str
) -> Dict[str, Any]:
    prompt = (
        f"中文原文：{stem}\n"
        f"用户原译：{original_translation}\n\n"
        "请批改用户译文，指出所有语法、自他动词、助词、时态、选词和语感问题，并提供标准译文和日常口语版译文。"
    )
    return call_ai(settings, CORRECTION_SYSTEM, prompt, expect_json=True)


SCREENSHOT_SYSTEM = """你是专业的日语教学老师。用户会上传一张日语学习截图，可能是：
1. 「翻译纠错」截图（包含中文原文如“今日一句话”和用户的日语翻译）
2. 「语法选择」或「语法填空」题目截图（如 JLPT 语法题、学习软件题目）

请先精确识别图片中的文字，再根据题型解析并严格返回合法 JSON：
{
  "card_type": "翻译纠错 或 语法选择 或 语法填空",
  "stem": "识别出的中文原文（翻译纠错）或日语题干（语法题）",
  "original_translation": "若是翻译纠错题，填用户原译；否则为空字符串",
  "options": ["若为选择题填选项数组，否则为空数组"],
  "answer": "标准修正译文（翻译纠错）或正确答案（语法题）",
  "casual_jp": "若是翻译纠错题，提供一版日常口语化表达；若是语法题，可将完整正确句子写在这里或留空",
  "score": 80,
  "corrections": [
    {"original": "原译片段", "revised": "修改后", "reason": "中文原因"}
  ],
  "explanation": "清晰简明的中文解析",
  "grammar_points": ["核心语法点1：中文说明"],
  "examples": ["相关例句1", "相关例句2"],
  "notes": "若图片有模糊之处请在此注明，否则为空字符串",
  "tags": ["相关标签，如 今日一句话 或 JLPT-N3"]
}
注：score 为 0-100 整数，仅在「翻译纠错」题中根据用户原译质量客观打分；若为纯语法选择题/填空题，score 填 null。"""


def analyze_screenshot(
    settings: Dict[str, str], image_base64: str, image_mime: str, hint: str = ""
) -> Dict[str, Any]:
    prompt = "请识别截图中的日语学习内容，完成批改或解题，并按要求返回 JSON。"
    if hint.strip():
        prompt += f"\n用户补充说明：{hint.strip()}"
    return call_ai(
        settings,
        SCREENSHOT_SYSTEM,
        prompt,
        image_base64=image_base64,
        image_mime=image_mime,
        expect_json=True,
    )


LOOKUP_SYSTEM = """你是日语词典助手。用户会在日语句子中点击一个单词或划选一个短语/语法片段。
请结合它所在的句子语境，给出准确简明的中文解释。严格返回合法 JSON：
{
  "word": "原词或原型（如动词可写辞书形或原样）",
  "reading": "平假名读音",
  "pos": "词性（如 他动词 / 自动词 / な形容词 / 副词 / 惯用语 / 语法表达）",
  "meaning": "简洁准确的中文释义",
  "context_note": "在当前句子里的具体用法或注意事项（1-2句话）"
}"""


def lookup_word(settings: Dict[str, str], word: str, sentence: str) -> Dict[str, Any]:
    prompt = f"查询词/片段：{word}\n所在句子：{sentence}\n请返回 JSON 释义。"
    return call_ai(settings, LOOKUP_SYSTEM, prompt, expect_json=True)


DAILY_CHOICE_SYSTEM = """你是 JLPT 日语出题老师。请出一道自然、贴近真实语境的日语语法选择题。
严格返回合法 JSON：
{
  "card_type": "语法选择",
  "level": "N3",
  "stem": "带括号或横线留空的日语句子，如：何度説明しても、彼には（　　）理解してもらえなかった。",
  "options": ["选项A", "选项B", "选项C", "选项D"],
  "answer_index": 0,
  "answer": "正确选项文本",
  "casual_jp": "填入正确答案后的完整日语句子",
  "explanation": "简明中文解析，说明为什么选它以及干扰项为何不对",
  "grammar_points": ["考查的语法点：中文说明"],
  "examples": ["同语法点的另一个实用例句"],
  "tags": ["每日出题", "JLPT-N3"]
}"""

DAILY_TRANSLATION_SYSTEM = """你是日语老师。请出一道适合日常练习的中文句子（类似“今日一句话”风格），让学习者尝试翻译成日语。
严格返回合法 JSON：
{
  "level": "N3",
  "stem": "一句自然、实用的中文句子（15-35字左右）",
  "hint": "1-2个可参考的日语语法提示（不要直接给出完整答案）"
}"""


def generate_daily_quiz(
    settings: Dict[str, str], level: str = "N3", quiz_type: str = "choice"
) -> Dict[str, Any]:
    if quiz_type == "translation":
        prompt = f"请出一道适合 JLPT {level} 水平学习者的「今日一句话」中译日练习题。"
        return call_ai(settings, DAILY_TRANSLATION_SYSTEM, prompt, expect_json=True)
    prompt = f"请出一道 JLPT {level} 难度的日语语法四选一题目，确保只有一个最自然正确的答案。"
    data = call_ai(settings, DAILY_CHOICE_SYSTEM, prompt, expect_json=True)
    data["level"] = level
    return data
