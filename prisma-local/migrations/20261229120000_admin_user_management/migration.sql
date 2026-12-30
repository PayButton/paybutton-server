-- AlterTable
ALTER TABLE `UserProfile` ADD COLUMN `suspendedAt` DATETIME(3) NULL;

-- CreateTable
CREATE TABLE `AdminActionLog` (
    `id` INTEGER NOT NULL AUTO_INCREMENT,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `adminId` VARCHAR(255) NOT NULL,
    `targetUserId` VARCHAR(255) NOT NULL,
    `action` VARCHAR(64) NOT NULL,
    `description` TEXT NOT NULL,

    INDEX `AdminActionLog_targetUserId_id_idx`(`targetUserId`, `id`),
    PRIMARY KEY (`id`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
