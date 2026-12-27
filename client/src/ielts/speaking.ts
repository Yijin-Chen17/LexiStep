export const parts = [
  { name: '日常问答', seconds: 30, tip: '先直接回答，再补充一个理由或生活细节。' },
  { name: '个人陈述', seconds: 120, tip: '用 1 分钟记下关键词，再尝试连续讲 1–2 分钟。' },
  { name: '深入讨论', seconds: 60, tip: '说明观点和原因，举一个例子，再考虑另一种看法。' },
];

const topics = [
  {
    name: '城市与生活',
    warmup: ['Where do you usually go when you need a quiet moment?', 'How has your neighbourhood changed since you moved there?'],
    talk: 'Describe a place in your town that you would show a visitor.',
    cues: ['Where it is', 'What you can do there', 'Who you usually go with', 'Why it represents your town'],
    discussion: ['How should cities balance the needs of visitors and local residents?', 'What makes a public space worth protecting?'],
  },
  {
    name: '学习与成长',
    warmup: ['When do you find it easiest to concentrate?', 'Do you prefer to study on your own or with someone else?'],
    talk: 'Describe a skill you learned outside the classroom.',
    cues: ['What you learned', 'How you got started', 'What you found difficult', 'How the skill has helped you'],
    discussion: ['What skills are better learned outside school?', 'Who should pay for adults to learn new skills at work?'],
  },
  {
    name: '科技与沟通',
    warmup: ['How do you keep in touch with old friends?', 'When do you prefer a phone call to a text message?'],
    talk: 'Describe a time when technology helped you solve a problem.',
    cues: ['What happened', 'Which tool you chose', 'How you used it', 'What you would do differently next time'],
    discussion: ['How has technology changed the way people ask for help?', 'Should essential services always offer an alternative to online access?'],
  },
  {
    name: '饮食与文化',
    warmup: ['What do you like to eat on a busy day?', 'Who does most of the cooking in your home?'],
    talk: 'Describe a meal you still remember sharing with other people.',
    cues: ['When and where it took place', 'Who was there', 'What you ate', 'Why the occasion mattered to you'],
    discussion: ['How do family meals shape the habits of children?', 'Why might traditional recipes change over time?'],
  },
  {
    name: '旅行与交通',
    warmup: ['What is your favourite way to get around your area?', 'What do you do on long journeys?'],
    talk: 'Describe a journey that did not go as planned.',
    cues: ['Where you were going', 'What went wrong', 'How you reacted', 'What you learnt from the experience'],
    discussion: ['How can governments encourage people to use public transport?', 'What impact can cheaper travel have on small communities?'],
  },
];

export interface Prompt {
  part: number;
  topic: string;
  question: string;
  cues?: string[];
}

export const prompts: Prompt[] = topics.flatMap(({ name: topic, warmup, talk, cues, discussion }) => [
  ...warmup.map(question => ({ topic, question, part: 1 })),
  { topic, question: talk, cues, part: 2 },
  ...discussion.map(question => ({ topic, question, part: 3 })),
]);

export function clock(seconds: number) {
  return [Math.floor(seconds / 60), seconds % 60].map(n => String(n).padStart(2, '0')).join(':');
}

export function timing(start: number, limit: number, now: number) {
  const elapsed = Math.max(0, Math.min(limit, Math.floor((now - start) / 1000)));
  return { elapsed, left: limit - elapsed };
}

export function answerOutcome(seconds: number, recording: boolean, interrupted: boolean, audio?: Blob) {
  const missing = recording && !audio?.size;
  const counted = !missing && !interrupted && Number.isFinite(seconds) && seconds >= 10;
  return { missing, counted };
}

export function audioExtension(type: string) {
  switch (type.split(';')[0]) {
    case 'audio/mp4': return 'm4a';
    case 'audio/ogg': return 'ogg';
    case 'audio/wav': return 'wav';
    default: return 'webm';
  }
}
