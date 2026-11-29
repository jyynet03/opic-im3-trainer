// OPIc IM3 Trainer — Gemini proxy (Cloudflare Worker)
//
// Security model
// - The Gemini API key lives ONLY in the Worker secret GEMINI_API_KEY (never in the repo or the page).
// - The page cannot send free-form prompts. It sends {task, data}; the prompts are built here,
//   so this endpoint cannot be used as a general-purpose Gemini proxy.
// - Only the allowed origin gets CORS headers, each IP is rate-limited, and every field is size-capped.
// - Nothing from the request or the model output is logged or stored.

const TYPE = {
  intro: "자기소개", desc: "묘사", routine: "루틴", past: "경험", ask: "질문하기", solve: "문제해결",
  rel: "관련 경험", compare: "비교", issue: "이슈", ava: "Ava에게 질문",
};
const MAX_BODY = 40_000;

const str = (v, max) => (typeof v === "string" ? v : v == null ? "" : String(v)).slice(0, max);
const num = (v) => (Number.isFinite(+v) ? Math.max(0, Math.min(3600, Math.round(+v))) : 0);

function corsHeaders(origin) {
  return {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
    "Access-Control-Max-Age": "86400",
    Vary: "Origin",
  };
}
function json(body, status, origin) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
      ...(origin ? corsHeaders(origin) : {}),
    },
  });
}

/* ---------- prompts (kept in sync with the page's claude.ai prompts) ---------- */
function promptAnswer(d) {
  const type = TYPE[str(d.type, 20)] || "묘사";
  const secs = num(d.secs);
  const profile = str(d.profile, 1500);
  return `너는 ACTFL OPIc 채점 기준을 잘 아는, 한국인 학습자 전담 영어 스피킹 코치다.
아래는 OPIc 문항과 학습자의 답변이다. 답변은 음성 인식 결과라 구두점·철자 오류가 섞여 있을 수 있으니 그건 문제 삼지 마라.
학습자 목표: 2주 안에 IM3. 문항 유형: ${type}.${profile ? "\n학습자의 실제 정보(업그레이드 답변은 이 사실과 어긋나면 안 된다): " + profile : ""} 답변 시간: ${secs ? secs + "초" : "측정 안 됨"}.
채점 관점: (1) 질문에 맞는 과제 수행(묘사/루틴/과거 경험/질문하기/문제해결/비교) (2) 문장을 여러 개 자연스럽게 이어 말하는지(IM), 문단 수준인지(IH) (3) 시제, 특히 과거 경험의 과거형 유지 (4) 연결어·디테일·이유·감정 (5) 분량(1분 30초 이상 권장) (6) 이해 가능성. 사소한 문법보다 소통과 분량을 더 중시하라.
JSON 하나로만 답하라. 형식:
{"level":"IL|IM1|IM2|IM3|IH|AL 중 하나","summary":"한국어 2문장 총평","strengths":["한국어, 최대 3개"],"fixes":[{"original":"학습자가 실제로 한 영어 문장","better":"자연스럽게 고친 영어 문장","why":"한국어 한 줄"}],"add_ideas":["답변에 덧붙이면 좋은 쉬운 영어 문장 2~3개"],"upgraded":"학습자의 내용과 사실을 살려 IM3~IH 수준으로 다시 쓴 영어 답변. 10~14문장, 쉬운 구어체, 외운 티 나지 않게","next_tip":"다음 연습에서 할 한 가지(한국어)"}
fixes는 최대 4개.

[문항]
${str(d.question, 600)}

[학습자 답변]
${str(d.answer, 4000)}`;
}

function promptMock(d) {
  const mode = d.mode === "56" ? "5~6단계" : "3~4단계";
  const items = (Array.isArray(d.items) ? d.items : []).slice(0, 15);
  const body = items
    .map((it, i) => `Q${num(it.n) || i + 1} [${TYPE[str(it.type, 20)] || ""}] ${str(it.question, 600)}\n답변(${num(it.secs) || "?"}초): ${str(it.answer, 1500) || "(무응답)"}`)
    .join("\n\n");
  return `너는 ACTFL OPIc 채점 기준을 잘 아는 한국인 학습자 전담 영어 스피킹 코치다. 아래는 학습자의 OPIc 모의고사 ${mode} 전체 답변(음성 인식 결과, 구두점 오류 무시)이다. 목표는 IM3.
전체 수행을 보고 JSON 하나로만 답하라:
{"level":"IL|IM1|IM2|IM3|IH|AL 중 하나","summary":"한국어 3문장 총평","per":[{"n":문항번호,"comment":"한국어 한 줄"}],"patterns":["반복되는 약점, 한국어, 최대 3개"],"plan":["남은 기간에 할 구체적 연습, 한국어, 3개"]}
per는 1번 자기소개를 포함해 모든 문항에 대해 쓰라.

${body}`;
}

function promptScripts(d) {
  let raw = "";
  try { raw = JSON.stringify(d.raw && typeof d.raw === "object" ? d.raw : {}).slice(0, 3000); } catch { raw = ""; }
  return `너는 OPIc 대비 영어 스피킹 코치다. 아래 학습자의 실제 정보를 바탕으로, 학습자가 시험에서 '자기 이야기'로 말할 답변 대본을 영어로 써라.
조건:
- IM3~IH 수준, 각 대본 10~14문장. 한국인 학습자가 실제로 말할 법한 쉬운 구어체. well, actually, you know 같은 표현을 조금 섞는다.
- 연결어를 다양하게 쓰고, 경험 문제(movie, travel)는 과거형을 끝까지 유지한다.
- 학습자 정보와 어긋나는 사실을 절대 지어내지 마라(예: 친구와 산다면 혼자 산다고 쓰지 말 것, 학생이면 졸업했다고 쓰지 말 것). 정보가 없는 디테일은 평범하고 그럴듯하게 채운다.
- 한국어로 적힌 정보는 자연스러운 영어로 옮겨 쓴다.
- 너무 완벽하거나 어려운 단어는 피한다. 외운 티가 덜 나게.
문항:
intro: Tell me a little bit about yourself.
home: Tell me about the place where you live. What does it look like?
park: What do you usually do when you go to the park? (루틴)
movie: Tell me about the most memorable movie you have seen. (과거 경험)
travel: Tell me about a memorable trip you took. (과거 경험)
rp_ask: 이번 주말 친구와 영화를 보려고 극장에 전화해 질문 3~4개 하기.
rp_solve: 극장에 갔더니 표가 매진. 친구에게 전화해 상황 설명하고 대안 2~3개 제시.
ava: Ava가 "I live in an apartment, too. Ask me three or four questions about my home."이라고 함. Ava에게 질문 3~4개.
JSON 하나로만 답하라: {"intro":"","home":"","park":"","movie":"","travel":"","rp_ask":"","rp_solve":"","ava":""}

[학습자 정보 요약]
${str(d.summary, 2000)}

[입력 원본]
${raw}`;
}

const TASKS = { answer: promptAnswer, mock: promptMock, scripts: promptScripts };

/* ---------- Gemini ---------- */
async function callGemini(env, prompt) {
  const model = (env.GEMINI_MODEL || "gemini-flash-latest").replace(/[^a-zA-Z0-9.\-]/g, "");
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 55_000);
  try {
    const res = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-goog-api-key": env.GEMINI_API_KEY },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: prompt }] }],
        generationConfig: { responseMimeType: "application/json", temperature: 0.7, maxOutputTokens: 4096 },
      }),
      signal: ctrl.signal,
    });
    if (res.status === 429) return { error: "rate_limited", status: 429 };
    if (!res.ok) return { error: "upstream_error", status: 502 };
    const data = await res.json();
    const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
    const cleaned = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
    try { return { result: JSON.parse(cleaned) }; } catch { return { error: "invalid_json", status: 502 }; }
  } catch {
    return { error: "upstream_error", status: 504 };
  } finally {
    clearTimeout(timer);
  }
}

export default {
  async fetch(request, env) {
    const allowed = (env.ALLOWED_ORIGINS || "").split(",").map((s) => s.trim()).filter(Boolean);
    const origin = request.headers.get("Origin") || "";
    const okOrigin = allowed.includes(origin) ? origin : null;

    if (request.method === "OPTIONS") {
      return okOrigin ? new Response(null, { status: 204, headers: corsHeaders(okOrigin) }) : new Response(null, { status: 403 });
    }
    if (request.method !== "POST") return json({ error: "method_not_allowed" }, 405, okOrigin);
    if (!okOrigin) return json({ error: "forbidden_origin" }, 403, null);
    if (!env.GEMINI_API_KEY) return json({ error: "not_configured" }, 503, okOrigin);

    if (env.RL) {
      const ip = request.headers.get("CF-Connecting-IP") || "unknown";
      const { success } = await env.RL.limit({ key: ip });
      if (!success) return json({ error: "rate_limited" }, 429, okOrigin);
    }

    const len = +(request.headers.get("Content-Length") || 0);
    if (len > MAX_BODY) return json({ error: "too_large" }, 413, okOrigin);
    let body;
    try {
      const text = await request.text();
      if (text.length > MAX_BODY) return json({ error: "too_large" }, 413, okOrigin);
      body = JSON.parse(text);
    } catch {
      return json({ error: "bad_request" }, 400, okOrigin);
    }
    const build = TASKS[body?.task];
    if (!build || !body.data || typeof body.data !== "object") return json({ error: "bad_request" }, 400, okOrigin);

    const out = await callGemini(env, build(body.data));
    if (out.error) return json({ error: out.error }, out.status || 502, okOrigin);
    return json({ result: out.result }, 200, okOrigin);
  },
};
