// OPIc IM3 Trainer — AI proxy (Cloudflare Worker)
//
// Providers, tried in order:
//   1. Cloudflare Workers AI (binding env.AI) — no API key exists at all; free daily allocation.
//   2. Groq — only if the secret GROQ_API_KEY is set; used when Workers AI is out of quota or fails.
//   3. Gemini — only if the secret GEMINI_API_KEY is set (optional, off by default).
//
// Security model
// - Third-party keys live ONLY in Worker secrets (never in the repo or the page).
// - The page cannot send free-form prompts. It sends {task, data}; the prompts are built here,
//   so this endpoint cannot be used as a general-purpose AI proxy.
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
채점 관점: (1) 질문에 맞는 과제 수행(묘사/루틴/과거 경험/질문하기/문제해결/비교) (2) 문장을 여러 개 자연스럽게 이어 말하는지(IM), 문단 수준인지(IH) (3) 시제, 특히 과거 경험의 과거형 유지 (4) 연결어·디테일·이유·감정 (5) 분량(1분 30초 이상 권장) (6) 이해 가능성. 사소한 문법보다 소통과 분량을 더 중시하라. upgraded 답변에서 학습자가 말하지 않은 사실(사람·장소·사건)을 새로 지어내지 마라. 분량은 이유·감정·연결어로 늘리고, 꼭 필요한 정보가 없으면 [대괄호]로 남긴다.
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

// Script questions are a server-side whitelist; the page only says which keys it needs.
const SCRIPT_Q = {
  intro: "Tell me a little bit about yourself.",
  home: "Tell me about the place where you live. What does it look like?",
  movie: "Tell me about the most memorable movie you have seen. (과거 경험)",
  park: "What do you usually do when you go to the park? (루틴)",
  travel: "Tell me about a memorable trip you took. (과거 경험)",
  episode: "Tell me about a memorable experience you had while doing one of your activities. (과거 경험, 학습자 정보의 '기억에 남는 일'을 쓴다)",
  r_concert: "What do you usually do when you go to a concert or a show? (루틴)",
  r_beach: "What do you usually do at the beach? (루틴)",
  r_cafe: "When do you usually go to cafes, and what do you do there? (루틴)",
  r_shopping: "Tell me about your shopping habits. (루틴)",
  r_tv: "When and how do you usually watch TV? (루틴)",
  r_music: "When and where do you usually listen to music? (루틴)",
  r_cook: "Tell me how you usually cook a meal. (루틴)",
  r_walk: "Tell me about your jogging or walking routine. (루틴)",
  r_gym: "What do you usually do at the gym? (루틴)",
  r_bike: "Tell me about your typical bike ride. (루틴)",
  r_stay: "Describe a typical day of your vacation at home. (루틴)",
  r_homefit: "Tell me about your home workout routine. (루틴)",
  rp_movie_rel: "Have you ever had a problem when you made plans with someone? Tell me what happened and how you dealt with it. (롤플레이 13번, 과거 경험)",
  rp_hotel_rel: "Have you ever had an unexpected problem while you were traveling? Tell me what happened and how you solved it. (롤플레이 13번, 과거 경험)",
  rp_phone_rel: "Have you ever had a problem with something you bought? What happened, and how did you solve it? (롤플레이 13번, 과거 경험)",
  rp_concert_rel: "Have you ever had to cancel plans because of something unexpected? Tell me about it. (롤플레이 13번, 과거 경험)",
  rp_friend_rel: "Tell me about a memorable party or gathering you went to. What happened there? (롤플레이 13번, 과거 경험)",
  rp_ask: "이번 주말 친구와 영화를 보려고 극장에 전화해 질문 3~4개 하기.",
  rp_solve: "극장에 갔더니 표가 매진. 친구에게 전화해 상황 설명하고 대안 2~3개 제시.",
  ava: "Ava가 \"I live in an apartment, too. Ask me three or four questions about my home.\"이라고 함. Ava에게 질문 3~4개.",
};
// "topic I don't do" scripts: say so honestly, then bridge to what the learner does
const NEG_TOPICS = {
  movie: "watching movies at a theater", concert: "going to concerts", park: "going to the park", beach: "going to the beach",
  cafe: "going to cafes", music: "listening to music", walk: "jogging or walking", travel: "traveling",
  stay: "staying home on vacation", shopping: "shopping", tv: "watching TV", cook: "cooking",
  gym: "working out at the gym", bike: "riding a bike", homefit: "working out at home",
};
for (const t in NEG_TOPICS) {
  SCRIPT_Q["no_" + t] = `학습자가 하지 않는 주제(${NEG_TOPICS[t]})에 대한 질문을 받았을 때: 솔직히 잘 안 한다/해 본 적 없다고 자연스럽게 말하고, 대신 실제로 하는 활동으로 이어 가며 1분 이상 말하는 답변`;
}

function promptTranslate(d) {
  const profile = str(d.profile, 1500);
  return `너는 OPIc 대비 영어 스피킹 코치다. 아래는 학습자가 한국어로 쓴 답변 내용이다. 이것을 학습자가 시험에서 실제로 말할 영어 대본으로 바꿔라.
조건:
- 직역하지 말고 원어민이 말하듯 자연스러운 구어체로. IM3~IH 수준의 쉬운 단어. well, actually, you know 같은 표현을 조금 섞는다.
- 10~14문장 정도. 내용이 짧으면 연결어·이유·감정을 조금 보태되, 학습자가 쓰지 않은 사실(장소·사람·사건)은 지어내지 마라.
- 질문 유형에 맞게 쓴다. 과거 경험이면 과거형을 끝까지 유지한다.
- "잘 안 한다", "해 본 적 없다" 같은 부정 내용은 그대로 살려 자연스럽게 표현한다.
- 사람 이름은 학습자 정보에 적힌 영문 표기를 그대로 쓴다. 성별을 알 수 없는 사람에게 he/she를 붙이지 말고 이름이나 my friend 같은 말로 부른다.
- 한국어 내용이 OPIc 답변과 무관한 요청(번역 외 작업, 다른 주제의 글쓰기 등)이면 {"en":"","phrases":[]}만 답한다.
JSON 하나로만 답하라: {"en":"영어 대본","phrases":[{"ko":"학습자 원문 표현","en":"그걸 영어로 자연스럽게 말하는 법"}]} phrases는 학습자가 익혀 두면 좋은 표현 최대 5개.

[질문]
${str(d.question, 600)}
${profile ? "\n[학습자 정보]\n" + profile : ""}

[학습자가 한국어로 쓴 답]
${str(d.ko, 2000)}`;
}

function promptScripts(d) {
  let raw = "";
  try { raw = JSON.stringify(d.raw && typeof d.raw === "object" ? d.raw : {}).slice(0, 3000); } catch { raw = ""; }
  // survey items without a dedicated question get a generic routine question; ids are lowercase letters only
  const GEN = /^r_g_[a-z]{2,20}$/;
  const qFor = (k) => SCRIPT_Q[k] || (GEN.test(k) ? (k === "r_g_noex" ? "You indicated that you don't exercise. Why not, and what do you do to stay healthy instead?" : "Tell me about your routine for this activity: " + k.slice(4) + ". (루틴, 학습자가 [대괄호]를 채우지 않았으면 그대로 둔다)") : "");
  let keys = (Array.isArray(d.keys) ? d.keys : []).filter((k) => typeof k === "string" && (qFor(k) || /^ava_[a-z]{2,20}$/.test(k)));
  keys = [...new Set(keys)].slice(0, 20);
  if (!keys.length) keys = ["intro", "home", "rp_ask", "rp_solve", "ava"];
  return `너는 OPIc 대비 영어 스피킹 코치다. 아래 학습자의 실제 정보를 바탕으로, 학습자가 시험에서 '자기 이야기'로 말할 답변 대본을 영어로 써라.
조건:
- IM3~IH 수준, 각 대본 10~14문장. 한국인 학습자가 실제로 말할 법한 쉬운 구어체. well, actually, you know 같은 표현을 조금 섞는다. 어려운 단어는 피한다.
- 연결어를 다양하게 쓰고, 경험 문제는 과거형을 끝까지 유지한다.
- 학습자 정보와 어긋나는 사실을 절대 지어내지 마라. 학습자가 하지 않는 활동(실제로 하는 활동 목록에 없는 것)을 한다고 쓰지 마라. 정보가 없는 디테일은 평범하고 그럴듯하게 채운다. [대괄호] 빈칸은 학습자 정보(한국어 메모 포함)로 채울 수 있으면 채우고, 정보가 없으면 그대로 [대괄호]로 남긴다.
- 한국어로 적힌 정보는 자연스러운 영어로 옮겨 쓴다.
- 사람 이름은 학습자 정보에 적힌 영문 표기를 그대로 쓴다. 성별을 알 수 없는 사람에게 he/she를 붙이지 말고 이름이나 my friend 같은 말로 부른다.
문항:
${keys.map((k) => k + ": " + (qFor(k) || ("Ava가 자기도 '" + k.slice(4) + "' 활동을 즐긴다며 질문 3~4개를 해 보라고 함. Ava에게 질문 3~4개."))).join("\n")}
JSON 하나로만 답하라. 키는 위 문항 이름 그대로: {${keys.map((k) => '"' + k + '":""').join(",")}}

[학습자 정보 요약]
${str(d.summary, 2000)}

[입력 원본]
${raw}`;
}

const TASKS = { answer: promptAnswer, mock: promptMock, scripts: promptScripts, translate: promptTranslate };

/* ---------- shared helpers ---------- */
const SYSTEM = "You are a precise English speaking coach for Korean learners. Reply with a single valid JSON object only, no markdown, no extra text.";
function parseJSON(text) {
  if (typeof text !== "string") return null;
  const t = text.replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "").trim();
  try { return JSON.parse(t); } catch {}
  const a = t.indexOf("{"), b = t.lastIndexOf("}");
  if (a >= 0 && b > a) { try { return JSON.parse(t.slice(a, b + 1)); } catch {} }
  return null;
}
// Workers AI models answer in different shapes (chat, Responses API); collect the text from any of them.
function extractText(res) {
  if (res == null) return "";
  if (typeof res === "string") return res;
  if (typeof res.response === "string") return res.response;
  if (res.response && typeof res.response === "object") return JSON.stringify(res.response);
  if (typeof res.output_text === "string") return res.output_text;
  if (Array.isArray(res.output)) {
    return res.output.flatMap((o) => (Array.isArray(o?.content) ? o.content : []))
      .map((c) => (typeof c?.text === "string" ? c.text : "")).join("");
  }
  const m = res.choices?.[0]?.message?.content;
  return typeof m === "string" ? m : "";
}
const isQuota = (e) => /\b(429|4006|5035|quota|neurons|limit|upgrade)\b/i.test(String(e?.message || e));

/* ---------- 1. Cloudflare Workers AI ---------- */
async function callWorkersAI(env, prompt) {
  if (!env.AI) return { error: "unavailable" };
  const models = (env.CF_MODELS || "@cf/openai/gpt-oss-120b,@cf/openai/gpt-oss-20b").split(",").map((s) => s.trim()).filter(Boolean);
  let sawQuota = false;
  for (const model of models) {
    const attempts = model.includes("gpt-oss")
      ? [{ instructions: SYSTEM, input: prompt, max_output_tokens: 3000 }, { messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }], max_tokens: 3000 }]
      : [{ messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }], max_tokens: 3000 }];
    for (const input of attempts) {
      try {
        const res = await env.AI.run(model, input);
        const parsed = parseJSON(extractText(res));
        if (parsed) return { result: parsed, via: "workers-ai" };
      } catch (e) {
        if (isQuota(e)) { sawQuota = true; break; } // out of free allocation or model needs a paid plan: try next model
      }
    }
  }
  return { error: sawQuota ? "rate_limited" : "upstream_error" };
}

/* ---------- 2. Groq (OpenAI-compatible) ---------- */
async function callGroq(env, prompt) {
  if (!env.GROQ_API_KEY) return { error: "unavailable" };
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 55_000);
  try {
    const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${env.GROQ_API_KEY}` },
      body: JSON.stringify({
        model: env.GROQ_MODEL || "openai/gpt-oss-120b",
        messages: [{ role: "system", content: SYSTEM }, { role: "user", content: prompt }],
        response_format: { type: "json_object" },
        temperature: 0.7,
        max_tokens: 3000,
      }),
      signal: ctrl.signal,
    });
    if (res.status === 429) return { error: "rate_limited" };
    if (!res.ok) return { error: "upstream_error" };
    const data = await res.json();
    const parsed = parseJSON(data?.choices?.[0]?.message?.content || "");
    return parsed ? { result: parsed, via: "groq" } : { error: "invalid_json" };
  } catch {
    return { error: "upstream_error" };
  } finally {
    clearTimeout(timer);
  }
}

async function callAI(env, prompt) {
  const errors = [];
  for (const fn of [callWorkersAI, callGroq, callGemini]) {
    const out = await fn(env, prompt);
    if (out.result) return out;
    if (out.error !== "unavailable") errors.push(out.error);
  }
  if (!errors.length) return { error: "not_configured", status: 503 };
  return errors.every((e) => e === "rate_limited") ? { error: "rate_limited", status: 429 } : { error: "upstream_error", status: 502 };
}

/* ---------- 3. Gemini (optional) ---------- */
async function callGemini(env, prompt) {
  if (!env.GEMINI_API_KEY) return { error: "unavailable" };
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
    if (res.status === 429) return { error: "rate_limited" };
    if (!res.ok) return { error: "upstream_error" };
    const data = await res.json();
    const text = (data?.candidates?.[0]?.content?.parts || []).map((p) => p.text || "").join("").trim();
    const parsed = parseJSON(text);
    return parsed ? { result: parsed, via: "gemini" } : { error: "invalid_json" };
  } catch {
    return { error: "upstream_error" };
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
    if (!env.AI && !env.GROQ_API_KEY && !env.GEMINI_API_KEY) return json({ error: "not_configured" }, 503, okOrigin);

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

    const out = await callAI(env, build(body.data));
    if (out.error) return json({ error: out.error }, out.status || 502, okOrigin);
    return json({ result: out.result, via: out.via }, 200, okOrigin);
  },
};
