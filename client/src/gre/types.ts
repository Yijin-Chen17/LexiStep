import type { BankCategory, BankDocument, QuestionType, SourceLocation, SourceRegion, Subject } from '../../../shared/gre-bank.ts';
import type { GreStorage } from './storage.ts';

export interface GreCheckinInfo {
  answered: number;
  goal: number;
  eligible: boolean;
  checkedIn: boolean;
  canRefresh: boolean;
  onSetGoal: (goal: number) => void;
  onCheckin: () => Promise<void>;
  renderHistory: (row: HTMLElement) => void;
}

export interface GreDailyAttempt {
  bankTitle: string;
  correct: boolean;
  durationMs: number;
}

export interface GreScreenContext {
  store: GreStorage;
  navigate: (route: string) => void;
  signal: AbortSignal;
  accountId?: string;
  onGreAttempt?: (info: GreDailyAttempt | GreDailyAttempt[]) => void;
  getCheckinInfo?: () => GreCheckinInfo;
}

export interface DraftDocument extends BankDocument {
  role: 'questions' | 'answers';
}

export interface DraftMaterial {
  id: string;
  title: string;
  source: SourceRegion[];
  importKey?: string;
}

export type DraftQuestionType = QuestionType | 'unsupported';

export interface DraftQuestion {
  id: string;
  number: string;
  group: string;
  section: Subject;
  type: DraftQuestionType;
  labels: string[];
  min: number | null;
  max: number | null;
  blanks?: string[][] | null;
  answers: string[];
  answerPage: SourceLocation | null;
  evidence: string;
  explanation: string;
  source: SourceRegion[];
  materialIds: string[];
  verified: boolean;
}

export interface GreDraft {
  category?: BankCategory;
  id: string;
  title: string;
  documents: DraftDocument[];
  materials: DraftMaterial[];
  questions: DraftQuestion[];
  autoScan?: boolean;
  target?: 'private' | 'shared';
}

export interface GreFeedback {
  questionId: string;
  submitted: string[];
  correct: boolean;
  durationMs?: number;
  repeat?: boolean;
}

export interface ExamSection {
  subject: 'issue' | 'verbal' | 'quant' | 'mixed';
  ids: string[];
  seconds: number;
  usedMs?: number;
}

export interface GreExam {
  kind: 'timed' | 'mock';
  sections: ExamSection[];
  shortened: boolean;
  section: number;
  deadline: number;
  marked: string[];
  essay: string;
  prompt: string;
}

export interface GreSession {
  id: string;
  queue: string[];
  index: number;
  selection: string[];
  results: boolean[];
  records?: GreFeedback[];
  feedback: GreFeedback | null;
  answers?: Record<string, GreFeedback>;
  selections?: Record<string, string[]>;
  elapsedMs?: number;
  pendingTimes?: Record<string, number>;
  paceSeconds?: number;
  completed?: boolean;
  updatedAt?: number;
  exam?: GreExam;
  archive?: GreSession[];
  notes?: Record<string, string>;
}

export interface GreAttempt {
  questionId: string;
  tries: number;
  wrong: number;
  lastCorrect: boolean;
  lastSelection: string[];
  lastAt: string;
  starred?: boolean;
  starredAt?: number;
  lastDurationMs?: number;
}

export type GreMode = 'resume' | 'review' | 'all' | 'wrong' | 'starred' | Subject | QuestionType;
