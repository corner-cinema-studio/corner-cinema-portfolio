const form = document.querySelector('#inquiry-form');
const send = document.querySelector('#send');
const statusLine = document.querySelector('#status');
const work = (new URLSearchParams(location.search).get('work') || '').trim().slice(0, 160);
if (work) {
  document.querySelector('#reference').textContent = work;
  document.querySelector('#chosen').hidden = false;
}
async function connect() {
  try {
    const response = await fetch('api/inquiries/status', {cache: 'no-store'});
    if (!response.ok || (await response.json()).mode !== 'local') throw new Error();
    send.disabled = false;
    statusLine.textContent = '本機預覽會把詢價存入這台電腦。';
  } catch {
    statusLine.textContent = '此頁目前未連上收件服務，暫時無法送出詢價。';
  }
}
let lastSubmission;
async function submissionKey(payload) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(payload)));
  const signature = [...new Uint8Array(digest)].join('-');
  try { lastSubmission ??= JSON.parse(sessionStorage.getItem('cc-inquiry-attempt')); } catch {}
  if (lastSubmission?.signature !== signature) lastSubmission = {signature, id: crypto.randomUUID()};
  try { sessionStorage.setItem('cc-inquiry-attempt', JSON.stringify(lastSubmission)); } catch {}
  return lastSubmission.id;
}
form.addEventListener('submit', async event => {
  event.preventDefault();
  if (send.disabled) return;
  const payload = Object.fromEntries([...new FormData(form)].map(([name, value]) => [name, value.trim()]));
  for (const name of ['name','email','service','brief']) {
    if (!payload[name]) {
      form.elements[name].focus();
      statusLine.textContent = '請填寫必填欄位。';
      return;
    }
  }
  payload.work = work;
  send.disabled = true;
  statusLine.textContent = '正在送出…';
  try {
    const key = await submissionKey(payload);
    const response = await fetch('api/inquiries', {method: 'POST', headers: {'Content-Type':'application/json'}, body: JSON.stringify({key, ...payload})});
    const result = await response.json();
    if (!response.ok || !result.receipt) throw new Error(result.message || '收件服務未確認收件，請再試一次。');
    form.hidden = true;
    document.querySelector('#receipt').textContent = result.receipt;
    const confirmation = document.querySelector('#confirmation');
    confirmation.hidden = false;
    confirmation.focus();
  } catch (error) {
    statusLine.textContent = error instanceof TypeError || error instanceof SyntaxError ? '連線中斷，請再按一次送出。' : error.message;
    send.disabled = false;
  }
});
connect();
