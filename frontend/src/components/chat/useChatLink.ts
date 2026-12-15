/** Open the linked conversation when a dashboard URL contains a conversationId. */
import { useEffect } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useChatStore } from '../../store/chatStore';

export function useChatLink() {
  const openChat = useChatStore((state) => state.openChat);
  const [searchParams] = useSearchParams();

  useEffect(() => {
    const conversationId = searchParams.get('conversationId');
    if (conversationId) openChat(conversationId);
  }, [searchParams, openChat]);

  return openChat;
}
