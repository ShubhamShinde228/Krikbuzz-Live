export interface ChatMessage {
  id: string;
  match_id?: string;
  user_id: string;
  name: string;
  text: string;
  created_at: string;
}
