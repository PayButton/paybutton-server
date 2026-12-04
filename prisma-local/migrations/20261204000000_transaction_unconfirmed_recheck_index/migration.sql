-- CreateIndex
CREATE INDEX `Transaction_confirmed_orphaned_timestamp_idx` ON `Transaction`(`confirmed`, `orphaned`, `timestamp`);
