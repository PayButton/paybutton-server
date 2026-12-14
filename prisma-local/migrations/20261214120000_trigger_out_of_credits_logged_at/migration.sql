-- AlterTable
ALTER TABLE `PaybuttonTrigger` ADD COLUMN `outOfCreditsLoggedAt` DATETIME(3) NULL;

-- CreateIndex
CREATE INDEX `TriggerLog_triggerId_actionType_createdAt_idx` ON `TriggerLog`(`triggerId`, `actionType`, `createdAt`);
