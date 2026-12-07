// Tour language (EN / KR), shared with the portal.
// Order: ?lang=en|kr (the portal's tour links pass it) -> the portal's saved choice -> English (the portal default).
// The page markup is Korean; in English the static texts are swapped here before the page is shown
// (tour.html hides them until then, so there is no flash of the other language).
const STORAGE_KEY = 'timorcrest_language';      // same key as src/i18n/translations.js
const norm = v => (v === 'en' ? 'en' : v === 'kr' || v === 'ko' ? 'kr' : null);

function detect() {
  const q = norm(new URLSearchParams(location.search).get('lang'));
  let saved = null;
  try {
    if (q) localStorage.setItem(STORAGE_KEY, q);  // the portal opens in the same language on the way back
    else saved = norm(localStorage.getItem(STORAGE_KEY));
  } catch (e) { /* storage blocked: the URL / default still decide */ }
  return q || saved || 'en';
}

export const LANG = detect();
export const EN = LANG === 'en';

// ---- texts the tour script writes (Korean / English)
const UI = {
  tourWord: ['3D 둘러보기', '3D Tour'],
  unitTour: ['세대 둘러보기', 'Unit Tour'],
  loading: ['공간을 불러오는 중… ', 'Loading the space… '],
  ready: ['준비 완료', 'Ready'],
  lowMemory: ['기기 그래픽 메모리가 부족합니다. 다른 앱을 닫고 새로고침해 주세요.',
    'Your device is low on graphics memory. Close other apps and reload the page.'],
  touchKeys: ['<span><kbd>화면 왼쪽 드래그</kbd></span><span>이동</span><span><kbd>화면 오른쪽 드래그</kbd></span><span>시점 회전</span>',
    '<span><kbd>Drag left side</kbd></span><span>Move</span><span><kbd>Drag right side</kbd></span><span>Look around</span>'],
  hintWalk: ['<kbd>W A S D</kbd> 이동 · 마우스 시점 · <kbd>Shift</kbd> 빠르게 · <kbd>Esc</kbd> 커서 해제',
    '<kbd>W A S D</kbd> move · mouse to look · <kbd>Shift</kbd> faster · <kbd>Esc</kbd> release cursor'],
  hintPaused: ['화면을 클릭하면 다시 둘러볼 수 있습니다 · 옵션은 오른쪽에서 선택',
    'Click the view to keep exploring · choose options on the right'],
  basePrice: ['기본', 'Standard'],
  community: ['커뮤니티 3F', 'Community 3F'],
  communityStart: ['3층 커뮤니티 · 수영장 둘러보기', '3F Community · Pool Tour'],
};
export const T = key => (UI[key] ? UI[key][EN ? 1 : 0] : key);

// ---- labels stored in the tours' scene.json (Korean) -> English
const LABELS = {
  '현관': 'Entrance', '거실': 'Living Room', '주방': 'Kitchen', '다이닝': 'Dining', '주방 · 다이닝': 'Kitchen · Dining',
  '주방 아일랜드': 'Kitchen Island', '거실 · 바다 전망': 'Living Room · Sea View', '거실 · 테라스': 'Living Room · Terrace',
  '안방': 'Master Bedroom', '안방 욕실': 'Master Bathroom', '욕실': 'Bathroom', '공용 욕실': 'Shared Bathroom',
  '드레스룸': 'Dressing Room', '다용도실': 'Utility Room', '팬트리': 'Pantry', '복도': 'Hallway', '테라스': 'Terrace',
  '북측 테라스': 'North Terrace', '정원': 'Garden', '정원 테라스': 'Garden Terrace', '알파룸': 'Alpha Room',
  '알파룸 (서재)': 'Alpha Room (Study)', '대피공간': 'Refuge Area', '메이드': "Maid's Room", '메이드룸': "Maid's Room",
  '메이드 욕실': "Maid's Bathroom", '세탁실': 'Laundry', '세탁실 · 메이드룸': "Laundry · Maid's Room",
  '파우더': 'Powder Room', '파우더룸': 'Powder Room',
  // community level
  '선데크': 'Sun Deck', '수영장': 'Pool', '카페 테라스': 'Café Terrace', '레스토랑 · 카페': 'Restaurant · Café',
  '피트니스': 'Fitness', '로비': 'Lobby',
  // interior options
  '바닥재': 'Flooring', '주방 가구 도어': 'Kitchen Cabinet Doors', '주방 상판': 'Kitchen Countertop',
  '거실 · 주방 · 침실': 'Living · Kitchen · Bedrooms', '아일랜드 · 벽면 상판': 'Island · Wall Counter',
  '하부장 · 상부장 · 키큰장': 'Base · Wall · Tall Cabinets',
  '다크 스톤': 'Dark Stone', '웜 아이보리': 'Warm Ivory', '웜 화이트 스톤': 'Warm White Stone', '이탈리안 마블': 'Italian Marble',
  '토프': 'Taupe', '프리미엄 웜 오크': 'Premium Warm Oak', '화이트': 'White', '화이트 마블': 'White Marble',
};
const NUMBERED = [[/^침실 (\d+)$/, 'Bedroom $1'], [/^욕실 (\d+)$/, 'Bathroom $1']];
export function L(label) {
  if (!EN || !label) return label;
  if (LABELS[label]) return LABELS[label];
  for (const [re, out] of NUMBERED) if (re.test(label)) return label.replace(re, out);
  return label;
}

// ---- static texts of tour.html
const STATIC_EN = {
  back: '← Portal',
  brandType: '3D Tour',
  mapCap: '<span>Floor plan</span><span>Click to move</span>',
  optToggle: '<span class="lg">Interior </span>Options',
  mapToggle: 'Floor plan',
  optsTitle: 'Interior Options',
  optsSub: 'Changes appear in the room right away <span class="tag">Sample prices</span>',
  optsTotal: 'Selected options total',
  optsNote: 'Prices shown are illustrative samples, not actual sale or option prices; final prices will be added later. Some furniture is shown slightly smaller than actual size.',
  disc: 'Some furniture is shown slightly smaller than actual size for presentation',
  hint: UI.hintWalk[1],
  startTitle: UI.unitTour[1],
  pct: UI.loading[1] + '0%',
  go: 'Start Tour',
  keys: '<span><kbd>W A S D</kbd></span><span>Move</span><span><kbd>Mouse</kbd></span><span>Look around</span>' +
    '<span><kbd>Shift</kbd></span><span>Walk faster</span><span><kbd>Esc</kbd></span><span>Release cursor · choose options</span>',
};
document.documentElement.lang = EN ? 'en' : 'ko';
if (EN) {
  for (const el of document.querySelectorAll('[data-i18n]')) {
    const v = STATIC_EN[el.dataset.i18n];
    if (v != null) el.innerHTML = v;
  }
  document.title = 'TIMOR CREST · 3D Tour';
}
document.documentElement.classList.remove('i18n-pending');
