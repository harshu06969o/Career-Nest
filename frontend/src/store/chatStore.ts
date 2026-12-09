/**
 * ============================================================================
 * LIVE CHAT DRAWER STORE (chatStore.ts)
 * ============================================================================
 * 
 * WHAT THIS FILE DOES:
 * - Manages the visibility and active conversation channel for the 1-on-1 Chat Drawer.
 * - Allows ANY component in the app (Navbar, Notification popover, Candidate row, Job card)
 *   to open the chat drawer with a single function call: `openChat(conversationId)`.
 * 
 * WHY USE A GLOBAL STORE FOR UI MODALS / DRAWERS?
 * - Prop Drilling Problem: If chat state were kept in `<Layout>`, every child component
 *   would need an `onOpenChat` callback passed down 3 to 5 levels of components.
 * - Zustand Solution: Any component imports `useChatStore` and directly calls `openChat(id)`,
 *   instantly sliding open the chat drawer with the selected candidate or recruiter!
 * 
 * CONNECTS TO:
 * - Live Chat Drawer (`../components/LiveChatDrawer.tsx`): Reads `isOpen` and `activeConversationId`
 * - Notification Bell (`../components/NotificationBell.tsx`): Opens chat when clicking shortlisted alerts
 * - Student & Recruiter Dashboards: Opens chat when clicking "Message Candidate/Recruiter" buttons
 * ============================================================================
 */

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
