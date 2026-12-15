/** Let any page open the shared drawer, optionally with a conversation already selected. */
import { create } from 'zustand';

interface ChatStoreState {
  isOpen: boolean;
  activeConversationId: string | null;
  openChat: (conversationId?: string | null) => void;
  closeChat: () => void;
}

export const useChatStore = create<ChatStoreState>((set) => ({
  isOpen: false,
  activeConversationId: null,

  /**
   * Opens the chat drawer and optionally navigates directly to a conversation.
   * If conversationId is omitted, opens the list of all conversations.
   */
  openChat: (conversationId = null) =>
    set({ isOpen: true, activeConversationId: conversationId }),

  /**
   * Closes the chat drawer and resets the active conversation ID.
   */
  closeChat: () => 
    set({ isOpen: false, activeConversationId: null }),
}));
