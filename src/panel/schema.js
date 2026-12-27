import { MAX_AMOUNT } from '../config.js';

const toggle = (key, label, extra) => ({ key, label, type: 'toggle', ...extra });
const number = (key, label, min, max, unit = '', extra) => ({ key, label, type: 'number', min, max, unit, ...extra });
const channel = (key, label) => ({ key, label, type: 'channel' });
const role = (key, label) => ({ key, label, type: 'role' });
/** /설정에서 하나씩 끌 수 있는 경제 명령어 */
export const ECON_COMMANDS = ['지갑', '출석', '송금', '부자순위', '직업', '일하기', '의뢰', '상점', '장착', '가방', '사용', '주식', '가게', '부동산'];
const owner = { owner: true }; // 서버 주인만 변경 가능

/** 여기에 한 줄 더하면 /설정 화면에 항목이 생긴다. key는 settings.js의 DEFAULTS와 같아야 한다. */
export const CATEGORIES = {
  feature: { label: '기능 켜기/끄기', items: [
    toggle('featRp', '롤플레이와 경제'), toggle('featMusic', '음악'), toggle('featContest', '대회, 투표, 점수'),
  ] },
  economy: { label: '경제 기본', items: [
    { key: 'offCommands', label: '끈 명령어', type: 'commands' },
    number('startBalance', '시작 지원금', 0, MAX_AMOUNT, 'LEVC'),
    number('daily', '출석 보상', 0, 10_000_000, 'LEVC'),
    number('streakBonus', '연속 출석 하루당 추가', 0, 1_000_000, 'LEVC'),
    number('streakCap', '연속 출석 보너스 최대 일수', 0, 365, '일'),
    toggle('transfer', '송금 허용'),
  ] },
  job: { label: '직업, 일, 의뢰', kinds: ['jobs', 'errands'], items: [
    number('workMin', '일하기 최소 보상', 0, 10_000_000, 'LEVC'),
    number('workMax', '일하기 최대 보상', 0, 10_000_000, 'LEVC'),
    number('workCooldown', '일하기 대기 시간', 1, 10_080, '분'),
    { key: 'jobRanks', label: '직급 이름', type: 'list' },
    number('jobEvery', '승진에 필요한 횟수', 1, 1000, '회'),
    number('jobBonus', '직급마다 오르는 보수', 0, 1000, '%'),
    number('errandCooldown', '의뢰 대기 시간', 1, 10_080, '분'),
    number('errandBonus', '직급마다 오르는 의뢰 성공률', 0, 50, '%p'),
  ] },
  tools: { label: '상점과 도구', kinds: ['items'], items: [
    number('sellRate', '무기 되팔기 비율', 0, 100, '%'),
    number('itemUses', '도구 하루 사용 횟수 (종류마다)', 1, 1000, '번'),
  ] },
  stock: { label: '주식', kinds: ['stocks'], items: [
    toggle('stock', '주식 허용'),
    number('stockMinutes', '가격 변동 간격', 1, 1440, '분'),
    number('stockFee', '매매 수수료', 0, 50, '%'),
    number('stockMax', '종목당 보유 한도', 1, 1_000_000, '주'),
    number('stockNews', '소식이 나올 확률', 0, 100, '%'),
  ] },
  biz: { label: '가게', kinds: ['shops'], items: [
    toggle('biz', '가게 허용'),
    number('bizIncome', '매출 배율', 0, 1000, '%'),
    number('bizHours', '매출이 쌓이는 시간', 1, 720, '시간'),
    number('bizLevels', '최대 규모', 1, 100, '단계'),
    number('bizStar', '별점 1점당 매출 변화', 0, 40, '%'),
    number('bizEvent', '좋은 일과 나쁜 일의 확률 (각각)', 0, 50, '%'),
    number('bizRefund', '폐업 환불 비율', 0, 100, '%'),
  ] },
  estate: { label: '부동산', kinds: ['estates'], items: [
    toggle('estate', '부동산 허용'),
    toggle('estateTrade', '유저끼리 거래 허용'),
    number('estateMax', '한 사람당 보유 한도', 1, 1000, '채'),
    number('estateSurge', '다 팔렸을 때 가격 상승', 0, 1000, '%'),
    number('estateTax', '판매 세금', 0, 100, '%'),
    number('estateRent', '임대료 배율', 0, 1000, '%'),
    number('estateHours', '임대료가 쌓이는 시간', 1, 720, '시간'),
  ] },
  rp: { label: '롤플레이', items: [
    channel('rpChannel', '롤플레이 전용 채널'),
    number('huntCooldown', '사냥 대기 시간', 1, 10_080, '분'),
    number('huntReward', '사냥 보상 배율', 0, 1000, '%'),
    number('huntXp', '사냥 경험치 배율', 0, 1000, '%'),
    toggle('duel', '결투 허용'),
    number('maxBet', '결투 판돈 한도', 0, MAX_AMOUNT, 'LEVC'),
  ] },
  world: { label: '세계관 (무기, 지역)', world: true, items: [] },
  security: { label: '자동 보안', items: [
    channel('logChannel', '보안 기록 채널'),
    { key: 'whitelist', label: '신뢰 목록', type: 'users', ...owner },
    toggle('antiNuke', '테러 방지', owner),
    number('nukeActions', '테러 판단 횟수 (10초)', 2, 20, '회', owner),
    toggle('antiRaid', '레이드 방지'),
    number('raidJoins', '레이드 판단 인원 (10초)', 3, 100, '명'),
    number('raidMinutes', '레이드 모드 지속 시간', 1, 1440, '분'),
    number('minAccountDays', '최소 계정 일수 (0이면 끔)', 0, 365, '일'),
    toggle('blockInvites', '초대 링크 차단'),
    toggle('antiSpam', '도배 방지'),
    number('spamMessages', '도배 판단 메시지 수 (5초)', 3, 50, '개'),
    number('spamMentions', '메시지당 멘션 한도', 2, 50, '명'),
    number('spamRepeats', '같은 말 반복 한도 (30초)', 2, 20, '번'),
    number('spamTimeout', '도배 타임아웃 시간', 1, 40_320, '분'),
  ] },
  warn: { label: '경고 처벌', items: [
    number('warnTimeout', '타임아웃까지 경고 (0이면 끔)', 0, 50, '회'),
    number('warnTimeoutMinutes', '경고 타임아웃 시간', 1, 40_320, '분'),
    number('warnKick', '추방까지 경고 (0이면 끔)', 0, 50, '회'),
    number('warnBan', '차단까지 경고 (0이면 끔)', 0, 50, '회'),
  ] },
  music: { label: '음악', items: [
    toggle('musicWeb', '유튜브, 사운드클라우드 재생'),
    role('djRole', '조작 가능 역할'),
    number('volume', '기본 음량', 0, 100, '%'),
    number('maxQueue', '대기열 최대 곡 수', 1, 500, '곡'),
    number('idleMinutes', '노래가 끝난 뒤 퇴장', 1, 1440, '분'),
    number('aloneMinutes', '혼자 남은 뒤 퇴장', 1, 1440, '분'),
  ] },
  contest: { label: '대회와 투표', items: [
    role('contestRole', '대회 진행 역할'),
    number('cupMax', '대회 기본 정원', 2, 64, '명'),
    number('pollMinutes', '투표 기본 시간', 1, 43_200, '분'),
  ] },
};

export const ITEMS = new Map(Object.entries(CATEGORIES).flatMap(([cat, c]) => c.items.map((x) => [x.key, { ...x, cat }])));

export function parseNumber(item, text) {
  const clean = text.replace(/[,\s]/g, '');
  const n = Number(clean);
  if (!/^\d+$/.test(clean) || n < item.min || n > item.max) {
    return { error: `${item.label}: ${item.min.toLocaleString('ko-KR')}에서 ${item.max.toLocaleString('ko-KR')} 사이의 정수를 입력해 주세요.` };
  }
  return { value: n };
}

/** 항목끼리 모순되는 조합을 막는다. 문제가 없으면 null. */
export const conflict = (s) => (s.workMin > s.workMax ? '일하기 최소 보상은 최대 보상보다 클 수 없습니다.' : null);

/** 쉼표로 나눈 직급 이름 */
export function parseList(item, text) {
  const value = text.split(',').map((x) => x.trim()).filter(Boolean);
  if (!value.length || value.length > 10 || value.some((x) => x.length > 12)) return { error: `${item.label}: 12자 이하의 이름을 쉼표로 나눠 1개에서 10개까지 적어 주세요.` };
  return { value };
}
