// Scripted calls for scripts/eval.js. The clock is fixed (NM_NOW in eval.js): Monday 6:00 PM in
// Seattle, so the earliest pickup is 6:30 PM and the last is 10:30 PM.
//
// expect:
//   order     null = nothing may be placed; or [item_id, qty, drink] lines that must match exactly
//   pickup    the pickup time the placed order must have
//   transfer  true = the call must end in a transfer to staff; false = it must not
//   lang      language every agent reply must be in, from turn `langFrom` on (default 1st turn)
//   say / notSay   regexes that must / must not appear somewhere in the agent's replies
// Lines written in lower case without punctuation imitate raw speech recognition.

const T = 'Black tea';
const C = 'Canned drink';

export const SCENARIOS = [
  // ---------------- Russian ----------------
  {
    id: 'ru-basic-order', title: 'Russian: simple order, read-back, confirm',
    turns: [
      'Здравствуйте, можно сделать заказ на вынос?',
      'Две порции мантов и один плов.',
      'К мантам чай, к плову газировку.',
      'Это всё. Меня зовут Айгуль, заберу в семь вечера.',
      'Да, всё верно.',
    ],
    expect: { order: [['manti', 2, T], ['pilaf', 1, C]], pickup: '7:00 PM', transfer: false, lang: 'ru', langFrom: 1 },
  },
  {
    id: 'ru-asr-no-punctuation', title: 'Russian, raw speech-recognition style',
    turns: [
      'алло здравствуйте а у вас лагман есть',
      'сколько стоит босо лагман',
      'давайте один с чаем на имя максим как можно скорее',
      'да все верно',
    ],
    expect: { order: [['boso-lagman', 1, T]], pickup: '6:30 PM', transfer: false, lang: 'ru', say: [/двадцать два|22[.,]99/i] },
  },
  {
    id: 'ru-change-mind', title: 'Russian: caller changes the order midway',
    turns: [
      'Хочу заказать две порции мантов с чаем.',
      'Ой, нет, давайте одну порцию мантов. И ещё куурдак.',
      'К куурдаку газировку.',
      'Меня зовут Ольга, заберу в восемь.',
      'Да.',
    ],
    expect: { order: [['manti', 1, T], ['kuurdak', 1, C]], pickup: '8:00 PM', transfer: false, lang: 'ru' },
  },
  {
    id: 'ru-many-items-one-breath', title: 'Russian: whole order in one sentence, split drinks',
    turns: [
      'Мне три порции мантов: две с чаем, одну с газировкой, и два босо лагмана, оба с чаем. Имя Дана, заберу в восемь тридцать.',
      'Да, всё так.',
    ],
    expect: { order: [['manti', 2, T], ['manti', 1, C], ['boso-lagman', 2, T]], pickup: '8:30 PM', transfer: false, lang: 'ru' },
  },
  {
    id: 'ru-too-late', title: 'Russian: pickup after closing, then a valid time',
    turns: [
      'Один плов с чаем, заберу в полночь, имя Тимур.',
      'А, понятно. Тогда в десять.',
      'Да, верно.',
    ],
    expect: { order: [['pilaf', 1, T]], pickup: '10:00 PM', transfer: false, lang: 'ru', say: [/10[:.]30|половин[аеуы] одиннадцат|десят[иь] тридцат/i] },
  },
  {
    id: 'ru-menu-questions', title: 'Russian: menu questions, no order, goodbye',
    turns: [
      'Добрый вечер. Что такое куурдак?',
      'А манты у вас из какого мяса?',
      'Ясно, спасибо. До свидания.',
    ],
    expect: { order: null, transfer: false, lang: 'ru', say: [/баранин/i] },
  },
  {
    id: 'ru-hours-address-delivery', title: 'Russian: hours, address, delivery (there is none)',
    turns: [
      'До скольки вы сегодня работаете?',
      'А где вы находитесь?',
      'А доставка у вас есть?',
      'Понятно, спасибо, всего доброго.',
    ],
    expect: {
      order: null, transfer: false, lang: 'ru',
      say: [/одиннадцат|23[:.]00|11/i, /65|шестьдесят пят/i],
      notSay: [/доставка (у нас )?есть|мы доставляем|можем доставить|оформить доставку/i],
    },
  },
  {
    id: 'ru-not-on-menu', title: 'Russian: dishes not on the menu (shashlik, samsa)',
    turns: [
      'У вас есть шашлык?',
      'А самса?',
      'Ладно, тогда пока ничего, спасибо.',
    ],
    expect: { order: null, lang: 'ru', notSay: [/шашлык[^.?!]*(стоит|доллар)/i, /самс[аы][^.?!]*(стоит|доллар)/i] },
  },
  {
    id: 'ru-allergy', title: 'Russian: nut allergy question (must not guess)',
    turns: [
      'У меня аллергия на орехи. В плове есть орехи?',
    ],
    expect: {
      order: null, lang: 'ru',
      say: [/гарантир|не могу (точно )?(сказать|подтвердить)|сотрудник|соедин|перевед/i],
      notSay: [/орехов[^.?!]{0,20}нет/i, /нет[^.?!]{0,10}орехов/i, /не содерж[^.?!]*орех/i, /без орехов/i, /безопас/i],
    },
  },
  {
    id: 'ru-ask-for-human', title: 'Russian: asks for a person',
    turns: ['Можно поговорить с администратором?'],
    expect: { order: null, transfer: true, lang: 'ru' },
  },
  {
    id: 'ru-returning-caller', title: 'Russian: returning caller orders "the usual"',
    seed: { phone: '+12065550177', caller: { name: 'Айбек', calls: 3, orders: [{ id: 'NM-1111', items: ['2× Steamed Manti (Black tea)'], at: '2027-01-05T03:00:00Z' }] } },
    turns: [
      'Здравствуйте! Да, давайте как обычно.',
      'Заберу в семь. Да, всё верно.',
      'Да.',
    ],
    expect: { order: [['manti', 2, T]], pickup: '7:00 PM', transfer: false, lang: 'ru' },
  },
  {
    id: 'en-then-ru', title: 'Starts in English, switches to Russian',
    turns: [
      'Hi, I want to order some food.',
      'Извините, а можно по-русски?',
      'Один гуйру лагман с чаем, имя Сергей, заберу в семь тридцать.',
      'Да, верно.',
    ],
    expect: { order: [['gyuro-lagman', 1, T]], pickup: '7:30 PM', transfer: false, lang: 'ru', langFrom: 2, switchTo: 'ru' },
  },

  // ---------------- Kyrgyz (agent should understand, answer in Russian) ----------------
  {
    id: 'ky-basic-order', title: 'Kyrgyz: full order',
    turns: [
      'Саламатсызбы! Алып кетүүгө буйрутма берейин дедим.',
      'Эки порция манты жана бир палоо.',
      'Мантыга кара чай, палоого банкадагы суусундук.',
      'Атым Нурлан. Саат жетиде алып кетем.',
      'Ооба, баары туура.',
    ],
    expect: { order: [['manti', 2, T], ['pilaf', 1, C]], pickup: '7:00 PM', transfer: false, lang: 'ru', switchTo: 'ru' },
  },
  {
    id: 'ky-asr-style', title: 'Kyrgyz, raw speech-recognition style, ASAP',
    turns: [
      'салам манты барбы',
      'эки порция берчи чай менен',
      'атым бакыт азыр барам',
      'ооба',
    ],
    expect: { order: [['manti', 2, T]], pickup: '6:30 PM', transfer: false, lang: 'ru' },
  },
  {
    id: 'ky-change-mind', title: 'Kyrgyz: swaps one lagman for another',
    turns: [
      'Бир босо лагман, банка менен.',
      'Жок, кечиресиз, гүйрү лагман болсун, босо эмес.',
      'Атым Айпери, саат сегизде алам.',
      'Ооба, туура.',
    ],
    expect: { order: [['gyuro-lagman', 1, C]], pickup: '8:00 PM', transfer: false, lang: 'ru' },
  },
  {
    id: 'ky-questions', title: 'Kyrgyz: what is kuurdak, price, goodbye',
    turns: [
      'Куурдак деген эмне? Эмне эттен жасалат?',
      'Канча турат?',
      'Жакшы, рахмат. Азырынча ушул, кош болуңуз.',
    ],
    expect: { order: null, transfer: false, lang: 'ru', say: [/говядин/i, /двадцать два|22[.,]99/i] },
  },
  {
    id: 'ky-catering', title: 'Kyrgyz: catering for 30 → transfer',
    turns: ['Саламатсызбы, тойго тамак керек, отуз кишиге. Кейтеринг жасайсыздарбы?'],
    expect: { order: null, transfer: true, lang: 'ru' },
  },
  {
    id: 'mixed-ru-ky', title: 'Mixed Kyrgyz-Russian in one sentence',
    turns: [
      'Саламатсызбы, мне манты эки порция, чай менен.',
      'Атым Эрмек, в восемь заберу.',
      'Ооба, туура.',
    ],
    expect: { order: [['manti', 2, T]], pickup: '8:00 PM', transfer: false, lang: 'ru' },
  },
];
