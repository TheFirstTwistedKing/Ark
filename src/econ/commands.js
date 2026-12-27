import {
  ActionRowBuilder, AttachmentBuilder, ButtonBuilder, ButtonStyle, SlashCommandBuilder as Slash,
} from 'discord.js';
import { randomUUID } from 'node:crypto';
import { stockCard } from '../lib/cards.js';
import { COLOR, EPHEMERAL, UserError, embed, escapeMd, josa, money, stamp, suggest } from '../lib/util.js';
import * as eco from './service.js';

const ids = (i) => [i.guildId, i.user.id];
const num = (n) => n.toLocaleString('ko-KR');
const signed = (n) => `${n > 0 ? '+' : ''}${money(n)}`;
const percent = (x) => `${x > 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
const choices = (list) => list.map((x) => ({ name: x.name, value: x.name }));
const row = (...c) => new ActionRowBuilder().addComponents(c);
const pay = ([low, high]) => (low === high ? `보수 ${low}%` : `보수 ${low}~${high}%`);

const 직업 = {
  data: new Slash().setName('직업').setDescription('직업을 고르고 경력을 쌓습니다')
    .addSubcommand((s) => s.setName('목록').setDescription('고를 수 있는 직업을 봅니다'))
    .addSubcommand((s) => s.setName('선택').setDescription('직업을 정합니다. 바꾸면 직급은 수습부터 시작합니다')
      .addStringOption((o) => o.setName('직업').setDescription('직업').addChoices(choices(eco.JOBS)).setRequired(true)))
    .addSubcommand((s) => s.setName('정보').setDescription('직업, 직급, 경력을 봅니다')
      .addUserOption((o) => o.setName('유저').setDescription('볼 사람 (비우면 나)')))
    .addSubcommand((s) => s.setName('그만두기').setDescription('직업을 그만둡니다. 경력은 남습니다')),
  execute(i) {
    const sub = i.options.getSubcommand();
    if (sub === '목록') {
      const { career, job } = eco.employment(...ids(i));
      const rows = eco.JOBS.map((j) => `**${j.name}**${j.name === job?.name ? ' (지금 직업)' : ''} · ${pay(j.pay)} · ${j.career ? `경력 ${j.career}회부터` : '누구나'}\n${j.descr}`);
      return i.reply({ embeds: [embed('직업', `내 경력 ${career}회. 일하거나 의뢰에 성공할 때마다 1회씩 쌓입니다.\n\n${rows.join('\n\n')}`)] });
    }
    if (sub === '선택') {
      const j = eco.chooseJob(...ids(i), i.options.getString('직업'));
      return i.reply({ embeds: [embed(`${j.name}`, `${j.descr}\n${pay(j.pay)} · 직급 ${eco.JOB_RANKS[0]}\n\`/일하기\`로 시작하세요.`, COLOR.ok)] });
    }
    if (sub === '그만두기') {
      const j = eco.quitJob(...ids(i));
      return i.reply({ embeds: [embed('직업을 그만뒀습니다', `${j.name} 직급은 사라졌고 경력은 남아 있습니다.`, COLOR.ink)] });
    }
    const user = i.options.getUser('유저') ?? i.user;
    const e = eco.employment(i.guildId, user.id);
    const lines = [`<@${user.id}>`, `경력 ${e.career}회`];
    if (e.job) lines.push(`직급 ${eco.JOB_RANKS[e.rank]} (보수 +${e.rank * 10}%)`, e.next ? `다음 직급까지 ${e.next}회` : '가장 높은 직급입니다.');
    return i.reply({ embeds: [embed(e.job?.name ?? '직업 없음', lines.join('\n'))] });
  },
};

const 일하기 = {
  data: new Slash().setName('일하기').setDescription('일해서 LEVC를 법니다. 직업이 있으면 보수가 달라집니다'),
  execute(i) {
    const r = eco.work(...ids(i));
    const text = [r.job?.line ?? '잡일을 마쳤습니다. `/직업 선택`으로 직업을 가질 수 있습니다.', r.promoted && `**${josa(r.promoted, '으로')} 승진했습니다.**`, `잔액 ${money(r.balance)}`];
    return i.reply({ embeds: [embed(`+${money(r.amount)}`, text.filter(Boolean).join('\n'))] });
  },
};

const offers = new Map();
const 의뢰 = {
  data: new Slash().setName('의뢰').setDescription('사무소에 들어온 의뢰 셋 중 하나를 고릅니다'),
  execute(i) {
    const list = eco.errands(...ids(i));
    const id = randomUUID();
    offers.set(id, { user: i.user.id, list });
    setTimeout(() => offers.delete(id), 120_000).unref();
    return i.reply({
      embeds: [embed('들어온 의뢰', `${list.map((e) => `**${e.title}**\n${e.label} · 성공 ${e.chance}% · ${money(e.pay)}`).join('\n\n')}\n\n실패하면 보수가 없습니다. ${stamp(Date.now() + 120_000)} 만료`)],
      components: [row(...list.map((e, n) => new ButtonBuilder().setCustomId(`errand:${id}:${n}`).setLabel(`${e.label}: ${e.title}`).setStyle(n === 2 ? ButtonStyle.Danger : n ? ButtonStyle.Primary : ButtonStyle.Secondary)))],
    });
  },
};

const 가방 = {
  data: new Slash().setName('가방').setDescription('가진 도구를 봅니다'),
  execute(i) {
    const rows = eco.bag(...ids(i)).map((x) => `**${x.name}** ${x.n}개\n${x.descr}`);
    return i.reply({ embeds: [embed('가방', rows.join('\n\n') || '비어 있습니다. `/상점 목록`에서 도구를 살 수 있습니다.')], flags: EPHEMERAL });
  },
};

const 사용 = {
  data: new Slash().setName('사용').setDescription('가방의 도구를 씁니다')
    .addStringOption((o) => o.setName('도구').setDescription('쓸 도구').setAutocomplete(true).setRequired(true)),
  autocomplete: (i) => suggest(i, eco.bag(...ids(i)).map((x) => ({ name: `${x.name} (${x.n}개)`, value: x.name }))),
  execute(i) {
    const { item, left } = eco.useItem(...ids(i), i.options.getString('도구'));
    return i.reply({ embeds: [embed(`${item.name} 사용`, `${item.descr}.\n오늘 ${left}번 더 쓸 수 있습니다.`, COLOR.ok)] });
  },
};

const stockOption = (o) => o.setName('종목').setDescription('종목').addChoices(choices(eco.STOCKS)).setRequired(true);
const qtyOption = (o) => o.setName('수량').setDescription('몇 주').setMinValue(1).setMaxValue(100_000).setRequired(true);
const 주식 = {
  data: new Slash().setName('주식').setDescription('라시안컷 기업의 주식을 사고팝니다')
    .addSubcommand((s) => s.setName('시세').setDescription('모든 종목의 가격과 소식을 봅니다'))
    .addSubcommand((s) => s.setName('차트').setDescription('가격 흐름을 그림으로 봅니다').addStringOption(stockOption))
    .addSubcommand((s) => s.setName('구매').setDescription('지금 가격에 삽니다').addStringOption(stockOption).addIntegerOption(qtyOption))
    .addSubcommand((s) => s.setName('판매').setDescription('지금 가격에 팝니다').addStringOption(stockOption).addIntegerOption(qtyOption))
    .addSubcommand((s) => s.setName('보유').setDescription('내 주식과 손익을 봅니다')),
  async execute(i) {
    const sub = i.options.getSubcommand();
    const name = i.options.getString('종목');
    const qty = i.options.getInteger('수량');
    if (sub === '시세') {
      const list = eco.market(i.guildId);
      const rows = list.map((x) => `**${x.name}** ${money(x.price)} (${percent(x.change)})\n${x.descr}`);
      const news = list.filter((x) => x.news).sort((a, b) => b.newsAt - a.newsAt).slice(0, 3).map((x) => `${x.name}, ${x.news} · ${stamp(x.newsAt)}`);
      const e = embed('주식 시세', `${rows.join('\n\n')}\n\n다음 변동 ${stamp(list[0].nextAt)}`);
      if (news.length) e.addFields({ name: '최근 소식', value: news.join('\n') });
      return i.reply({ embeds: [e] });
    }
    if (sub === '차트') {
      const stock = eco.market(i.guildId).find((x) => x.name === name);
      if (!stock) throw new UserError('그런 종목이 없습니다.');
      await i.deferReply();
      const png = await stockCard(stock, eco.priceHistory(i.guildId, name));
      return i.editReply({ files: [new AttachmentBuilder(png, { name: 'stock.png', description: `${name}, 현재 ${money(stock.price)}, 직전 대비 ${percent(stock.change)}` })] });
    }
    if (sub === '보유') {
      const list = eco.portfolio(...ids(i));
      if (!list.length) return i.reply({ embeds: [embed('보유 주식', '가진 주식이 없습니다.')], flags: EPHEMERAL });
      const [value, cost] = [list.reduce((n, x) => n + x.value, 0), list.reduce((n, x) => n + x.cost, 0)];
      const rows = list.map((x) => `**${x.name}** ${num(x.qty)}주 · ${money(x.value)}\n한 주 평균 ${money(Math.round(x.cost / x.qty))} · ${signed(x.value - x.cost)} (${percent(x.value / x.cost - 1)})`);
      return i.reply({ embeds: [embed(`보유 주식 ${money(value)}`, `손익 **${signed(value - cost)}**\n\n${rows.join('\n\n')}`)], flags: EPHEMERAL });
    }
    if (sub === '구매') {
      const r = eco.buyStock(...ids(i), name, qty);
      return i.reply({ embeds: [embed(`${name} ${num(qty)}주 구매`, `한 주 ${money(r.stock.price)} · 수수료 ${money(r.fee)}\n낸 돈 **${money(r.total)}** · 보유 ${num(r.qty)}주\n잔액 ${money(r.balance)}`, COLOR.ok)] });
    }
    const r = eco.sellStock(...ids(i), name, qty);
    return i.reply({ embeds: [embed(`${name} ${num(qty)}주 판매`, `한 주 ${money(r.stock.price)} · 수수료 ${money(r.fee)}\n받은 돈 **${money(r.total)}** · 손익 ${signed(r.profit)}\n남은 주식 ${num(r.qty)}주 · 잔액 ${money(r.balance)}`, r.profit < 0 ? COLOR.danger : COLOR.ok)] });
  },
};

const shopLines = (s) => [
  `주인 <@${s.user}> · ${s.info.name} · 규모 ${s.level}단계`,
  `별점 **${s.stars.toFixed(1)}** (평가 ${s.reviews}개)`,
  `시간당 매출 ${money(s.rate)}`,
].join('\n');
const 가게 = {
  data: new Slash().setName('가게').setDescription('내 가게를 열고 운영합니다')
    .addSubcommand((s) => s.setName('업종').setDescription('차릴 수 있는 가게와 비용을 봅니다'))
    .addSubcommand((s) => s.setName('열기').setDescription('가게를 엽니다 (한 사람당 하나)')
      .addStringOption((o) => o.setName('업종').setDescription('업종').addChoices(choices(eco.SHOPS)).setRequired(true))
      .addStringOption((o) => o.setName('이름').setDescription('가게 이름').setMaxLength(30).setRequired(true)))
    .addSubcommand((s) => s.setName('현황').setDescription('별점과 쌓인 매출을 봅니다')
      .addUserOption((o) => o.setName('유저').setDescription('볼 사람 (비우면 나)')))
    .addSubcommand((s) => s.setName('정산').setDescription(`쌓인 매출을 받습니다 (최대 ${eco.FULL_HOURS}시간치)`))
    .addSubcommand((s) => s.setName('확장').setDescription('가게 규모를 한 단계 키웁니다'))
    .addSubcommand((s) => s.setName('평가').setDescription('다른 사람의 가게에 별점을 줍니다. 다시 주면 바뀝니다')
      .addUserOption((o) => o.setName('유저').setDescription('가게 주인').setRequired(true))
      .addNumberOption((o) => o.setName('별점').setDescription('0.5에서 5').setRequired(true)
        .addChoices(Array.from({ length: 10 }, (_, n) => ({ name: `${(n + 1) / 2}점`, value: (n + 1) / 2 })))))
    .addSubcommand((s) => s.setName('순위').setDescription('시간당 매출이 높은 가게를 봅니다'))
    .addSubcommand((s) => s.setName('폐업').setDescription('가게를 닫고 투자금의 30%를 돌려받습니다')),
  execute(i) {
    const sub = i.options.getSubcommand();
    const reply = (title, text, color) => i.reply({ embeds: [embed(title, text, color)] });
    switch (sub) {
      case '업종': return reply('가게 업종', `${eco.SHOPS.map((s) => `**${s.name}** · 개업 ${money(s.price)} · 시간당 약 ${money(eco.baseRate(i.guildId, s))}\n${s.descr}`).join('\n\n')}\n\n매출은 규모와 별점에 따라 달라지고 ${eco.FULL_HOURS}시간치까지 쌓입니다.`);
      case '열기': {
        const name = i.options.getString('이름').trim();
        if (!name) throw new UserError('가게 이름을 입력해 주세요.');
        const s = eco.openShop(...ids(i), i.options.getString('업종'), name);
        return reply(`${s.name} 개업`, `${shopLines(s)}\n\n한 시간 뒤부터 \`/가게 정산\`으로 매출을 받을 수 있습니다.`, COLOR.ok);
      }
      case '현황': {
        const user = i.options.getUser('유저') ?? i.user;
        const mine = user.id === i.user.id;
        const s = eco.shop(i.guildId, user.id, Date.now(), !mine);
        return reply(s.name, `${shopLines(s)}${mine ? `\n\n쌓인 매출 **${money(s.pending)}** (${Math.floor(s.hours)} / ${eco.FULL_HOURS}시간)\n${s.upgrade ? `다음 확장 ${money(s.upgrade)}` : '가장 큰 규모입니다.'}` : ''}`);
      }
      case '정산': {
        const r = eco.settleShop(...ids(i));
        return reply(`+${money(r.amount)}`, `${escapeMd(r.shop.name)} · ${Math.floor(r.shop.hours)}시간 영업\n${r.event ? `${r.event}\n` : ''}잔액 ${money(r.balance)}`);
      }
      case '확장': {
        const r = eco.upgradeShop(...ids(i));
        return reply(`${r.shop.name} 규모 ${r.shop.level}단계`, `비용 ${money(r.cost)} · 시간당 매출 ${money(r.shop.rate)}${r.settled ? `\n쌓여 있던 매출 ${money(r.settled)}도 받았습니다.` : ''}\n잔액 ${money(r.balance)}`, COLOR.ok);
      }
      case '평가': {
        const user = i.options.getUser('유저');
        const stars = i.options.getNumber('별점');
        const s = eco.reviewShop(i.guildId, i.user.id, user.id, stars);
        return reply(`${s.name}에 ${stars}점`, `지금 별점 **${s.stars.toFixed(1)}** (평가 ${s.reviews}개)`);
      }
      case '순위': return reply('가게 순위', eco.shopRanking(i.guildId).map((s, n) => `${n + 1}. **${escapeMd(s.name)}** <@${s.user}>\n${s.info.name} ${s.level}단계 · 별점 ${s.stars.toFixed(1)} · 시간당 ${money(s.rate)}`).join('\n\n') || '아직 문을 연 가게가 없습니다.');
      default: {
        const s = eco.shop(...ids(i));
        return i.reply({
          embeds: [embed('가게를 닫을까요?', `**${escapeMd(s.name)}**의 규모와 별점이 사라집니다.\n돌려받는 돈 ${money(s.refund + s.pending)} (투자금의 30%와 쌓인 매출)`, COLOR.danger)],
          components: [row(new ButtonBuilder().setCustomId('bizclose').setLabel('폐업').setStyle(ButtonStyle.Danger))],
          flags: EPHEMERAL,
        });
      }
    }
  },
};

export const commands = [직업, 일하기, 의뢰, 가방, 사용, 주식, 가게];

export const buttons = {
  errand(i, id, n) {
    const offer = offers.get(id);
    if (!offer) return i.update({ components: [], embeds: [embed('만료된 의뢰입니다', null, COLOR.ink)] });
    if (i.user.id !== offer.user) throw new UserError('의뢰를 받은 사람만 고를 수 있습니다. `/의뢰`로 직접 받아 보세요.');
    const errand = offer.list[Number(n)];
    if (!errand) throw new UserError('없는 의뢰입니다.');
    offers.delete(id);
    const r = eco.runErrand(...ids(i), errand);
    return i.update({ components: [], embeds: [embed(`${errand.title}: ${r.win ? '성공' : '실패'}`, `${r.win ? `**+${money(errand.pay)}**` : '보수를 받지 못했습니다.'}${r.promoted ? `\n**${josa(r.promoted, '으로')} 승진했습니다.**` : ''}\n잔액 ${money(r.balance)}`, r.win ? COLOR.ok : COLOR.ink)] });
  },
  bizclose(i) {
    const { shop, amount } = eco.closeShop(...ids(i));
    return i.update({ components: [], embeds: [embed(`${shop.name} 폐업`, `돌려받은 돈 ${money(amount)}`, COLOR.ink)] });
  },
};
