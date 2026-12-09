-- AlterTable
ALTER TABLE "chat_messages" ADD COLUMN "clientMsgId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "chat_messages_conversationId_senderId_clientMsgId_key" ON "chat_messages"("conversationId", "senderId", "clientMsgId");
