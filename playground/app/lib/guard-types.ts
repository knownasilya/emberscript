// Shapes of the guard example's records (served by ./mock-api.ts).
export interface Profile {
  id: string;
  name: string;
  age: number;
  church: string;
  kind: 'child' | 'candidate';
  guardian: string;
  bio?: string;
}
export interface Invite {
  id: string;
  email: string;
  role: string;
  invited_by: string;
  accepted_at: string | null;
}
export interface Suggestion {
  id: string;
  child: string;
  candidate: string;
}
export interface Question {
  id: string;
  prompt: string;
  answer: string;
}
