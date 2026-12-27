-- AlterTable
ALTER TABLE `PaybuttonTrigger` ADD COLUMN `disabledAt` DATETIME(3) NULL;

-- AlterTable
ALTER TABLE `UserProfile` ADD COLUMN `triggersDisabledAt` DATETIME(3) NULL;
