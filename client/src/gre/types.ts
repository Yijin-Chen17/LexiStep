import type { BankDocument, QuestionType, SourceLocation, SourceRegion, Subject } from '../../../shared/gre-bank.ts';
import type { GreStorage } from './storage.ts';

export interface GreScreenContext {
  store: GreStorage;
  navigate: (route: string) => void;
  signal: AbortSignal;
  accountId?: string;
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
  completed?: boolean;
  updatedAt?: number;
}

export interface GreAttempt {
  questionId: string;
  tries: number;
  wrong: number;
  lastCorrect: boolean;
  lastSelection: string[];
  lastAt: string;
  starred?: boolean;
  lastDurationMs?: number;
}

export type GreMode = 'resume' | 'all' | 'wrong' | 'starred' | Subject | QuestionType;
