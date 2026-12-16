import type React from 'react';

export type PageId =
  | 'dashboard'
  | 'today'
  | 'subjects'
  | 'schedule'
  | 'grades'
  | 'homework'
  | 'flashcards'
  | 'ai';

export interface NavItem {
  id: PageId;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  description: string;
}

export interface Subject {
  id: string;
  user_id: string;
  title: string;
  target_grade: number;
}

export interface ScheduleEntry {
  id: string;
  subject_id: string;
  day_of_week: number;
  lesson_number: number;
}

export interface Grade {
  id: string;
  subject_id: string;
  value: number;
  date: string;
  type: string;
}

export interface Homework {
  id: string;
  subject_id: string;
  description: string;
  due_date: string;
  is_completed: boolean;
  priority: number;
}

export interface DaySchedule {
  day: string;
  lessons: string[];
}

// --- Дополнения для логики четвертей и архива в Subjects / Grades ---

export type QuarterNumber = 1 | 2 | 3 | 4;
export type QuarterGrade = number | null;

export interface SubjectItem {
  id: string;
  name: string;
  q1: QuarterGrade;
  q2: QuarterGrade;
  q3: QuarterGrade;
  q4: QuarterGrade;
  yearGrade: number | null;
  targetGrade: number | null;
}

export type WorkType =
  | 'Контрольная работа'
  | 'Самостоятельная работа'
  | 'Ответ у доски'
  | 'Домашнее задание'
  | 'Тест / диктант';

export interface GradeEntry {
  id: string;
  subjectId: string;
  subjectName: string;
  value: number;
  workType: WorkType;
  comment: string;
  date: string;
  createdAt: number;
}

export interface ArchivedGradeEntry {
  id: string;
  quarter: QuarterNumber;
  subjectId: string;
  subjectName: string;
  value: number;
  workType: string;
  comment: string;
  date: string;
  createdAt: number;
  archivedAt: number;
}

export interface AuthUser {
  id: string;
  name: string;
  username?: string;
  avatarUrl?: string;
  login: string;
  gradeClass: string;
  isDemo?: boolean;
  createdAt: number;
}

// --- Типы для ИИ-центра управления и домашек из чата ---

export type HomeworkPriority = 'high' | 'medium' | 'low';

export interface HomeworkItem {
  id: string;
  subjectName: string;
  task: string;
  dueDate: string;
  priority: HomeworkPriority;
  reason?: string;
  completed: boolean;
  createdAt: number;
}

export type ScheduleLessonAction = {
  type: 'set_schedule_lesson';
  day: string;
  lessonNumber: number;
  subjectName: string;
};

export type ScheduleDayPatchAction = {
  type: 'set_schedule_day';
  day: string;
  lessons: string[];
  clearExisting?: boolean;
};

export type ScheduleWeekPatchAction = {
  type: 'set_schedule_week';
  schedule: Record<string, string[]>;
  replaceWeek?: boolean;
};

export type AddFlashcardsBatchAction = {
  type: 'add_flashcards';
  subjectName?: string;
  cards: Array<{
    front: string;
    back: string;
    subjectName?: string;
  }>;
};

export type AiAction =
  | {
      type: 'add_grade';
      subjectName: string;
      value: number;
      workType?: WorkType;
      comment?: string;
      date?: string;
    }
  | {
      type: 'add_homework';
      subjectName: string;
      task: string;
      dueDate?: string;
      priority?: HomeworkPriority;
      reason?: string;
    }
  | {
      type: 'set_target_grade';
      subjectName?: string;
      targetGrade: number;
    }
  | ScheduleLessonAction
  | ScheduleDayPatchAction
  | ScheduleWeekPatchAction
  | AddFlashcardsBatchAction;

    export type AiProviderKind = 'cloudflare' | 'cohere' | 'gemini';

export interface AiChatImagePreview {
  previewUrl: string;
  fileName?: string;
}

export interface AiChatMessageItem {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  images?: AiChatImagePreview[];
  quiz?: AiQuizPayload;
  appliedLogs?: string[];
  createdAt: number;
}

export interface AiChatSession {
  id: string;
  title: string;
  provider: AiProviderKind;
  messages: AiChatMessageItem[];
  updatedAt: number;
}

export interface AiQuizQuestion {
  id: string;
  question: string;
  options: string[];
  correctIndex: number;
  explanation?: string;
}

export interface AiQuizPayload {
  title: string;
  subjectName?: string;
  questions: AiQuizQuestion[];
}

export interface FlashcardItem {
  id: string;
  front: string;
  back: string;
  subjectName: string;
  source: 'manual' | 'quiz';
  needsReview: boolean;
  createdAt: number;
}