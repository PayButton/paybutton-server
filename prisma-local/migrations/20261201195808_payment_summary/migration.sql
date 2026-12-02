-- CreateTable
CREATE TABLE `AddressPaymentSummary` (
    `addressId` VARCHAR(191) NOT NULL,
    `bucketStart` INTEGER NOT NULL,
    `usdPriceId` INTEGER NOT NULL,
    `cadPriceId` INTEGER NOT NULL,
    `paymentCount` INTEGER NOT NULL,
    `amount` DECIMAL(36, 8) NOT NULL,
    `lastPayment` INTEGER NOT NULL,

    PRIMARY KEY (`addressId`, `bucketStart`, `usdPriceId`, `cadPriceId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `AddressPaymentSummaryState` (
    `addressId` VARCHAR(191) NOT NULL,
    `lockVersion` INTEGER NOT NULL DEFAULT 0,
    `invalidations` INTEGER NOT NULL DEFAULT 0,
    `builtAt` DATETIME(3) NULL,

    INDEX `AddressPaymentSummaryState_builtAt_idx`(`builtAt`),
    PRIMARY KEY (`addressId`)
) DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `AddressPaymentSummary` ADD CONSTRAINT `AddressPaymentSummary_addressId_fkey` FOREIGN KEY (`addressId`) REFERENCES `Address`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `AddressPaymentSummaryState` ADD CONSTRAINT `AddressPaymentSummaryState_addressId_fkey` FOREIGN KEY (`addressId`) REFERENCES `Address`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;
