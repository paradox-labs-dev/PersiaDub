const input = document.getElementById('guideApiInput');
const eyeBtn = document.getElementById('guideEyeBtn');
const saveBtn = document.getElementById('guideSaveBtn');
const badge = document.getElementById('guideApiBadge');
const saveMsg = document.getElementById('guideSaveMsg');

function refreshBadge(hasKey) {
  if (hasKey) {
    badge.textContent = 'کلید API ذخیره شده ✓';
    badge.className = 'status-tag tag-ok';
  } else {
    badge.textContent = 'کلید ثبت نشده';
    badge.className = 'status-tag tag-warn';
  }
}

eyeBtn.addEventListener('click', () => {
  const isPass = input.type === 'password';
  input.type = isPass ? 'text' : 'password';
  eyeBtn.textContent = isPass ? 'مخفی' : 'نمایش';
});

async function handleSave() {
  const key = input.value.trim();
  await chrome.storage.local.set({ apiKey: key });
  refreshBadge(Boolean(key));
  saveMsg.textContent = key
    ? 'کلید API با موفقیت ذخیره شد! اکنون می‌توانید وارد یوتیوب شده و دوبله زنده پرشیا داب را شروع کنید.'
    : 'کلید API پاک شد.';
}

saveBtn.addEventListener('click', handleSave);
input.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') handleSave();
});

(async () => {
  const { apiKey = '' } = await chrome.storage.local.get({ apiKey: '' });
  input.value = apiKey;
  refreshBadge(Boolean(apiKey.trim()));
})();
