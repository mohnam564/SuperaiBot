const E = Deno.env;
const TG = E.get("TELEGRAM_BOT_TOKEN")!, GK = E.get("GROQ_API_KEY")!, PK = E.get("POLLINATIONS_API_KEY")!;
const SEC = E.get("TELEGRAM_WEBHOOK_SECRET") || "", SU = E.get("SUPABASE_URL")!;
const ALLOW = (E.get("ALLOWED_USER_IDS") || "").split(",").map((s) => s.trim()).filter(Boolean);
const API = `https://api.telegram.org/bot${TG}`;
const KEYS: string[] = [];
if (E.get("SUPABASE_SERVICE_ROLE_KEY")) KEYS.push(E.get("SUPABASE_SERVICE_ROLE_KEY")!);
try { for (const v of Object.values(JSON.parse(E.get("SUPABASE_SECRET_KEYS") || "{}"))) if (typeof v === "string" && v) KEYS.push(v); } catch {}

const FMT = " قوانین تلگرام: هرگز از جدول، تگ <br> یا # استفاده نکن. فقط با **تیتر**، بولت (•)، فاصله و نیم‌فاصله درست بنویس.";
const MODES: Record<string, [string, string]> = {
  normal: ["🤖 عادی", "تو دستیار هوشمند فارسی‌زبان و دقیق هستی. به فارسی روان پاسخ بده." + FMT],
  translator: ["🌐 مترجم", "مترجم حرفه‌ای: فارسی را به انگلیسی طبیعی و غیرفارسی را به فارسی سلیس ترجمه کن." + FMT],
  coder: ["💻 برنامه‌نویس", "مهندس نرم‌افزار ارشد: کد تمیز بنویس و توضیح کوتاه فارسی بده." + FMT],
};
const MODELS: Record<string, string> = {
  "qwen/qwen3.8-27b": "✨ Qwen 3.8 (بهترین فارسی)",
  "openai/gpt-oss-20b": "⚡ GPT-OSS 20B (سریع)",
  "openai/gpt-oss-120b": "🧠 GPT-OSS 120B (قوی)",
};
const MENU = { keyboard: [[{ text: "🎭 تغییر حالت" }, { text: "🧠 تغییر مدل" }], [{ text: "🎨 راهنمای عکس" }, { text: "🗑 پاک کردن حافظه" }]], resize_keyboard: true };

async function sb(path: string, opt: RequestInit = {}) {
  let last: Response | null = null;
  for (const k of KEYS) {
    const h: Record<string, string> = { apikey: k, "Content-Type": "application/json", ...(opt.headers as Record<string, string> || {}) };
    if (!k.startsWith("sb_")) h["Authorization"] = `Bearer ${k}`;
    const r = await fetch(`${SU}/rest/v1/${path}`, { ...opt, headers: h });
    if (r.ok || (r.status !== 401 && r.status !== 403)) return r;
    last = r;
  }
  return last!;
}

async function getState(id: number) {
  const r = await sb(`bot_users?chat_id=eq.${id}&select=mode,model,last_img_prompt`);
  if (r?.ok) { const d = await r.json(); if (d?.[0]) return { mode: d[0].mode || "normal", model: d[0].model || "qwen/qwen3.8-27b", last: d[0].last_img_prompt || null }; }
  await setState(id, { mode: "normal", model: "qwen/qwen3.8-27b" });
  return { mode: "normal", model: "qwen/qwen3.8-27b", last: null };
}
const setState = (id: number, p: Record<string, unknown>) => sb("bot_users?on_conflict=chat_id", { method: "POST", headers: { Prefer: "resolution=merge-duplicates" }, body: JSON.stringify({ chat_id: id, ...p }) });
const getHist = async (id: number) => { const r = await sb(`bot_messages?chat_id=eq.${id}&select=role,content&order=id.desc&limit=10`); return r?.ok ? (await r.json()).reverse() : []; };
const saveMsg = (id: number, role: string, content: string) => sb("bot_messages", { method: "POST", body: JSON.stringify({ chat_id: id, role, content: content.slice(0, 4000) }) });
const tg = (m: string, b: Record<string, unknown>) => fetch(`${API}/${m}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(b) });

function toHTML(s: string) {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/^#{1,6}\s+(.+)$/gm, "<b>$1</b>").replace(/\*\*([\s\S]+?)\*\*/g, "<b>$1</b>").replace(/`([^`\n]+)`/g, "<code>$1</code>");
}
async function send(id: number, text: string, act = false) {
  const t = text.slice(0, 3900) || "پاسخی دریافت نشد.";
  const rm = act ? { inline_keyboard: [[{ text: "📝 خلاصه‌تر کن", callback_data: "act:sum" }, { text: "🔊 تبدیل به ویس", callback_data: "act:tts" }]] } : MENU;
  const r = await tg("sendMessage", { chat_id: id, text: toHTML(t), parse_mode: "HTML", reply_markup: rm });
  if (!r.ok) await tg("sendMessage", { chat_id: id, text: t, reply_markup: rm });
}

async function groq(messages: unknown[], model = "qwen/qwen3.8-27b", web = false) {
  const body: Record<string, unknown> = { model, messages, max_tokens: 1800 };
  if (model.includes("gpt-oss")) body.reasoning_effort = "low";
  if (web) body.tools = [{ type: "browser_search" }];
  const r = await fetch("https://api.groq.com/openai/v1/chat/completions", { method: "POST", headers: { "Content-Type": "application/json", Authorization: `Bearer ${GK}` }, body: JSON.stringify(body) });
  const d = await r.json();
  if (!r.ok) throw new Error(`Groq ${r.status}: ${d.error?.message || "Err"}`);
  return d.choices?.[0]?.message?.content?.trim() || "";
}

async function tgFile(fid: string) {
  const i = await (await fetch(`${API}/getFile?file_id=${fid}`)).json();
  const url = `https://api.telegram.org/file/bot${TG}/${i.result.file_path}`;
  return { bytes: new Uint8Array(await (await fetch(url)).arrayBuffer()), url };
}

async function makeImg(id: number, p: string, editUrl?: string) {
  await send(id, editUrl ? "🎨 در حال ویرایش عکس..." : "🎨 در حال ساخت عکس...");
  const en = (await groq([{ role: "system", content: "Translate to concise English image prompt only." }, { role: "user", content: p }], "openai/gpt-oss-20b")) || p;
  let u = `https://gen.pollinations.ai/image/${encodeURIComponent(en)}?width=1024&height=1024&seed=${Math.floor(Math.random() * 999999)}`;
  if (editUrl) u += `&model=black-forest-labs/flux.2-klein-4b&image=${encodeURIComponent(editUrl)}`;
  let r = await fetch(u, { headers: { Authorization: `Bearer ${PK}` } });
  if (!r.ok && editUrl) r = await fetch(`https://gen.pollinations.ai/image/${encodeURIComponent(en)}?model=kontext&image=${encodeURIComponent(editUrl)}`, { headers: { Authorization: `Bearer ${PK}` } });
  if (!r.ok) return send(id, `خطای عکس (${r.status})`);
  const f = new FormData();
  f.append("chat_id", String(id)); f.append("photo", await r.blob(), "i.jpg"); f.append("caption", p.slice(0, 900));
  if (!editUrl) f.append("reply_markup", JSON.stringify({ inline_keyboard: [[{ text: "🔄 ساخت مجدد", callback_data: "act:regen" }]] }));
  await fetch(`${API}/sendPhoto`, { method: "POST", body: f });
}

async function makeTTS(id: number, text: string) {
  const c = encodeURIComponent(text.slice(0, 800));
  let r = await fetch(`https://gen.pollinations.ai/audio/${c}?model=elevenlabs&voice=adam`, { headers: { Authorization: `Bearer ${PK}` } });
  if (!r.ok) r = await fetch(`https://gen.pollinations.ai/audio/${c}?voice=nova`, { headers: { Authorization: `Bearer ${PK}` } });
  if (!r.ok) return send(id, `خطای ویس (${r.status})`);
  const f = new FormData();
  f.append("chat_id", String(id)); f.append("audio", await r.blob(), "v.mp3");
  await fetch(`${API}/sendAudio`, { method: "POST", body: f });
}

Deno.serve(async (req) => {
  if (SEC && req.headers.get("x-telegram-bot-api-secret-token") !== SEC) return new Response("401", { status: 401 });
  let cid: number | null = null;
  try {
    const up = await req.json();
    if (up.callback_query) {
      const cb = up.callback_query; cid = cb.message?.chat?.id;
      await tg("answerCallbackQuery", { callback_query_id: cb.id });
      if (!cid || (ALLOW.length && !ALLOW.includes(String(cb.from?.id || "")))) return new Response("ok");
      const d: string = cb.data || "";
      if (d.startsWith("mode:")) { const m = d.slice(5); if (MODES[m]) { await setState(cid, { mode: m }); await send(cid, `حالت شد: **${MODES[m][0]}**`); } }
      else if (d.startsWith("mod:")) { const m = d.slice(4); if (MODELS[m]) { await setState(cid, { model: m }); await send(cid, `مدل شد: **${MODELS[m]}**`); } }
      else if (d === "act:regen") { const st = await getState(cid); await (st.last ? makeImg(cid, st.last) : send(cid, "پرامپتی نیست؛ /img بزنید.")); }
      else if (d === "act:sum" && cb.message?.text) { const st = await getState(cid); await send(cid, "**📝 خلاصه:**\n\n" + await groq([{ role: "system", content: "در ۳ بولت کوتاه فارسی خلاصه کن." + FMT }, { role: "user", content: cb.message.text }], st.model)); }
      else if (d === "act:tts" && cb.message?.text) await makeTTS(cid, cb.message.text);
      return new Response("ok");
    }
    const msg = up.message; if (!msg) return new Response("ok");
    cid = msg.chat.id; const uid = String(msg.from?.id || cid), txt: string = msg.text || "";
    if (txt === "/id") { await send(cid, `آی‌دی: \`${uid}\``); return new Response("ok"); }
    if (ALLOW.length && !ALLOW.includes(uid)) { await send(cid, "⛔️ دسترسی ندارید."); return new Response("ok"); }
    if (txt === "/debug") { const r = await sb(`bot_users?chat_id=eq.${cid}&select=*`); await send(cid, `DB: ${r.status} | Keys: ${KEYS.length}`); return new Response("ok"); }

    const st = await getState(cid);
    if (txt === "/start" || txt === "/help") return send(cid, "**ربات آماده است:**\n• چت با حافظه\n• `/img توضیح` ساخت عکس\n• ارسال عکس + کپشن «ویرایش ...»\n• ارسال ویس\n• `/web سوال` جستجوی وب\n• ارسال لینک برای خلاصه\n• `/tts متن` ویس\n• `/model` تغییر مدل | `/mode` تغییر حالت | `/clear` پاک کردن حافظه").then(() => new Response("ok"));
    if (txt === "/clear" || txt === "🗑 پاک کردن حافظه") { await sb(`bot_messages?chat_id=eq.${cid}`, { method: "DELETE" }); return send(cid, "🧹 حافظه پاک شد.").then(() => new Response("ok")); }
    if (txt === "/mode" || txt === "🎭 تغییر حالت") { await tg("sendMessage", { chat_id: cid, text: `حالت فعلی: ${MODES[st.mode]?.[0]}`, reply_markup: { inline_keyboard: Object.entries(MODES).map(([k, v]) => [{ text: v[0], callback_data: `mode:${k}` }]) } }); return new Response("ok"); }
    if (txt === "/model" || txt === "🧠 تغییر مدل") { await tg("sendMessage", { chat_id: cid, text: `مدل فعلی: ${MODELS[st.model] || st.model}`, reply_markup: { inline_keyboard: Object.entries(MODELS).map(([k, v]) => [{ text: v, callback_data: `mod:${k}` }]) } }); return new Response("ok"); }
    if (txt === "🎨 راهنمای عکس") return send(cid, "• ساخت: `/img گربه فضانورد`\n• ویرایش: عکس + کپشن «ویرایش شبش کن»\n• جستجو: `/web قیمت طلا`").then(() => new Response("ok"));

    const im = txt.match(/^\/img(?:@\w+)?\s+([\s\S]+)/i);
    if (im) { await setState(cid, { last_img_prompt: im[1].trim() }); await makeImg(cid, im[1].trim()); return new Response("ok"); }
    const tm = txt.match(/^\/tts(?:@\w+)?\s+([\s\S]+)/i);
    if (tm) { await makeTTS(cid, tm[1].trim()); return new Response("ok"); }
    const wm = txt.match(/^\/web(?:@\w+)?\s+([\s\S]+)/i);
    if (wm) { await send(cid, "🔎 در حال جستجو..."); await send(cid, await groq([{ role: "system", content: "با جستجوی وب به فارسی دقیق پاسخ بده." + FMT }, { role: "user", content: wm[1].trim() }], "openai/gpt-oss-120b", true), true); return new Response("ok"); }

    if (msg.photo) {
      const { bytes, url } = await tgFile(msg.photo[msg.photo.length - 1].file_id), cap = (msg.caption || "").trim();
      if (/(ویرایش|ادیت|تغییر|edit)/i.test(cap)) { await makeImg(cid, cap.replace(/(ویرایش|ادیت|edit)\s*:?\s*/i, "").trim() || "بهبود کیفیت", url); return new Response("ok"); }
      let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
      await send(cid, await groq([{ role: "user", content: [{ type: "text", text: (cap || "تصویر را به فارسی توضیح بده.") + FMT }, { type: "image_url", image_url: { url: `data:image/jpeg;base64,${btoa(bin)}` } }] }], "qwen/qwen3.8-27b"), true);
      return new Response("ok");
    }

    const aud = msg.voice || msg.audio;
    if (aud) {
      const { bytes } = await tgFile(aud.file_id), f = new FormData();
      f.append("file", new Blob([bytes], { type: "audio/ogg" }), "v.ogg"); f.append("model", "whisper-large-v3-turbo");
      const sr = await fetch("https://api.groq.com/openai/v1/audio/transcriptions", { method: "POST", headers: { Authorization: `Bearer ${GK}` }, body: f });
      const sd = await sr.json(); const ut = (sd.text || "").trim();
      if (!sr.ok || !ut) return send(cid, "صدایی تشخیص داده نشد.").then(() => new Response("ok"));
      const h = await getHist(cid), rep = await groq([{ role: "system", content: MODES[st.mode]?.[1] || MODES.normal[1] }, ...h, { role: "user", content: ut }], st.model);
      await saveMsg(cid, "user", ut); await saveMsg(cid, "assistant", rep);
      await send(cid, `**🎙 متن ویس:** ${ut}\n\n${rep}`, true); return new Response("ok");
    }

    const um = txt.match(/https?:\/\/[^\s]+/i);
    if (um) {
      await send(cid, "📄 در حال خواندن صفحه...");
      const pg = (await (await fetch(um[0], { headers: { "User-Agent": "Mozilla/5.0" } })).text()).replace(/<script[\s\S]*?<\/script>|<style[\s\S]*?<\/style>|<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 8000);
      await send(cid, await groq([{ role: "system", content: "محتوای صفحه را به فارسی خلاصه کن." + FMT }, { role: "user", content: `${txt}\n\n${pg}` }], st.model), true);
      return new Response("ok");
    }

    if (txt) {
      const h = await getHist(cid), rep = await groq([{ role: "system", content: MODES[st.mode]?.[1] || MODES.normal[1] }, ...h, { role: "user", content: txt }], st.model);
      await saveMsg(cid, "user", txt); await saveMsg(cid, "assistant", rep);
      await send(cid, rep, true);
    }
  } catch (e) { if (cid) await send(cid, `خطا: ${e instanceof Error ? e.message : String(e)}`); }
  return new Response("ok");
});
