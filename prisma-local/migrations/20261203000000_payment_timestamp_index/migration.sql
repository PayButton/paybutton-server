-- Lets a user's payments be paged in timestamp order straight from the index,
-- and counted by date without reading the rows. (addressId, isPayment,
-- timestamp) serves every lookup the old (addressId, isPayment) index did, so
-- it replaces it. The new index is created first so the addressId foreign key
-- always has one.
CREATE INDEX `Transaction_addressId_isPayment_timestamp_idx` ON `Transaction`(`addressId`, `isPayment`, `timestamp`);

DROP INDEX `Transaction_addressId_isPayment_idx` ON `Transaction`;
