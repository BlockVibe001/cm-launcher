/* ============================================================
 * feat_ai.js — AI 面板的两件新版件事
 *   1) 联网开关：打开后先查必应实时结果，再让模型基于资料回答
 *   2) 语音通话：说完自动发 → 答完自动读 → 读完接着听，可随时结束
 * 只往面板里加按钮和状态条，不改 app.js 的发送 / 渲染逻辑。
 * ============================================================ */
(function () {
  'use strict';

  const api = window.api;
  if (!api) return;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const $ = (id) => document.getElementById(id);

  /* ---------- 1. 联网 ---------- */
  let webOn = false;
  try { webOn = localStorage.getItem('aiWebMode') === '1'; } catch (e) { /* ignore */ }
  window.__aiWebMode = webOn;

  window.__aiWebPrefetch = async (text) => {
    if (!api.aiWebSearch) return '';
    let r = null;
    try { r = await api.aiWebSearch(text); } catch (e) { return ''; }
    if (!r || !r.ok || !Array.isArray(r.items) || !r.items.length) return '';
    const lines = r.items.map((it, i) => `[${i + 1}] ${it.title}\n摘要：${it.desc || '（无摘要）'}\n链接：${it.link}`);
    return '下面这些是刚刚联网检索到的实时资料（必应）。优先依据这些资料回答；资料没覆盖到的地方可以补充常识，但要说明是补充的。'
      + '回答末尾用「来源」列出你实际用到的链接。\n\n' + lines.join('\n\n');
  };

  function syncWebUI() {
    document.querySelectorAll('.ai-web-toggle').forEach((b) => b.classList.toggle('on', webOn));
  }

  function setWeb(on) {
    webOn = !!on;
    window.__aiWebMode = webOn;
    try { localStorage.setItem('aiWebMode', webOn ? '1' : '0'); } catch (e) { /* ignore */ }
    syncWebUI();
  }

  /* ---------- 2. 语音通话 ---------- */
  let callOn = false;
  let callBar = null;
  let callStatus = null;

  const callSay = (t) => { if (callStatus) callStatus.textContent = t; };

  function lastAssistantText() {
    const list = document.querySelectorAll('#ai-chat-messages .ai-msg.assistant .ai-bubble');
    const last = list[list.length - 1];
    return last ? (last.innerText || '').trim() : '';
  }

  // 发送时按钮会 disabled，回答结束再放开：用它判断这一轮有没有答完
  async function waitAnswer(timeout = 120000) {
    const sb = $('ai-chat-send');
    const t0 = Date.now();
    let started = false;
    while (Date.now() - t0 < 4000) {
      if (sb && sb.disabled) { started = true; break; }
      await sleep(120);
    }
    if (!started) return '';
    while (Date.now() - t0 < timeout) {
      if (!sb || !sb.disabled) break;
      await sleep(220);
    }
    await sleep(280);
    return lastAssistantText();
  }

  function speakWait(text) {
    return new Promise((resolve) => {
      const V = window.XingyunVoice;
      if (!V || !text) { resolve(); return; }
      let voice = '';
      try { voice = localStorage.getItem('aiVoice') || ''; } catch (e) { /* ignore */ }
      const sel = $('ai-voice-sel');
      if (sel && sel.value && sel.value !== 'auto') voice = sel.value;
      let done = false;
      const fin = () => { if (done) return; done = true; resolve(); };
      try { V.speak(text, voice, fin); } catch (e) { fin(); }
      // 朗读回调不来时的兜底：按字数估个上限，别把通话卡死
      setTimeout(fin, Math.min(90000, Math.max(8000, text.length * 260)));
    });
  }

  async function callLoop() {
    const input = $('ai-chat-input');
    const sb = $('ai-chat-send');
    while (callOn) {
      callSay('正在聆听，请说话…');
      let r = null;
      try { r = await api.aiSpeechListen(9); } catch (e) { r = null; }
      if (!callOn) break;
      const said = r && r.text ? String(r.text).trim() : '';
      if (!said) {
        callSay('没听清，再说一次…');
        await sleep(600);
        continue;
      }
      callSay('你说：' + said);
      if (input) {
        input.value = said;
        input.dispatchEvent(new Event('input', { bubbles: true }));
      }
      await sleep(140);
      callSay('星云正在想…');
      if (sb) sb.click();
      const answer = await waitAnswer();
      if (!callOn) break;
      if (answer) {
        callSay('正在读答案…');
        await speakWait(answer.slice(0, 1200));
      }
      if (!callOn) break;
      await sleep(260);
    }
  }

  function startCall() {
    if (callOn) return;
    callOn = true;
    if (callBar) callBar.hidden = false;
    document.querySelectorAll('.ai-call-btn').forEach((b) => b.classList.add('on'));
    callLoop().catch(() => { stopCall(); });
  }

  function stopCall() {
    if (!callOn) return;
    callOn = false;
    if (callBar) callBar.hidden = true;
    document.querySelectorAll('.ai-call-btn').forEach((b) => b.classList.remove('on'));
    try { if (api.aiSpeechCancel) api.aiSpeechCancel(); } catch (e) { /* ignore */ }
    try { if (window.XingyunVoice && window.XingyunVoice.stop) window.XingyunVoice.stop(); } catch (e) { /* ignore */ }
  }

  /* ---------- 3. 往面板里塞控件 ---------- */
  function enhance(overlay) {
    if (!overlay || overlay.dataset.aiEnhanced === '1') return;
    overlay.dataset.aiEnhanced = '1';

    const quickRow = overlay.querySelector('.ai-quick-row');
    const composer = overlay.querySelector('.ai-composer');

    if (quickRow && !overlay.querySelector('.ai-web-toggle')) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ai-web-toggle' + (webOn ? ' on' : '');
      b.title = '打开后先上网查资料再回答，回答里会带来源链接';
      b.innerHTML = '<span class="ai-web-dot"></span>联网';
      b.onclick = () => setWeb(!webOn);
      quickRow.insertBefore(b, quickRow.firstChild);
    }

    if (quickRow && !overlay.querySelector('.ai-call-btn')) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ai-chip ai-call-btn';
      b.title = '连续语音对话：说完自动发、答完自动读、读完继续听';
      b.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" '
        + 'stroke-linecap="round" stroke-linejoin="round" style="width:14px;height:14px;margin-right:5px">'
        + '<path d="M12 4a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V7a3 3 0 0 1 3-3Z"/>'
        + '<path d="M6 11v1a6 6 0 0 0 12 0v-1"/><path d="M12 18v3"/></svg>通话';
      b.onclick = () => (callOn ? stopCall() : startCall());
      quickRow.appendChild(b);
    }

    if (composer && !overlay.querySelector('.ai-call-bar')) {
      const bar = document.createElement('div');
      bar.className = 'ai-call-bar';
      bar.hidden = true;
      bar.innerHTML = '<span class="ai-call-text">正在聆听，请说话…</span>'
        + '<button class="ai-call-stop" type="button">结束</button>';
      bar.querySelector('.ai-call-stop').onclick = () => stopCall();
      composer.insertBefore(bar, composer.firstChild);
      callBar = bar;
      callStatus = bar.querySelector('.ai-call-text');
    }

    syncWebUI();
  }

  /* ---------- 4. 监听面板出现 ---------- */
  const watch = () => {
    const ov = document.getElementById('ai-modal-overlay');
    if (ov) enhance(ov);
  };
  try {
    new MutationObserver(watch).observe(document.body, { childList: true });
  } catch (e) { /* ignore */ }
  watch();

  // 关掉面板就结束通话，避免后台一直开着麦克风
  document.addEventListener('click', (e) => {
    const t = e.target;
    if (!t || !t.closest) return;
    if (callOn && t.closest('#ai-modal-close')) stopCall();
  }, true);

  window.__nebulaAIExtra = { setWeb, getWeb: () => webOn, startCall, stopCall };
})();
