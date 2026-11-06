-- AlterTable
ALTER TABLE "users" ADD COLUMN "email_hash" VARCHAR(255),
ADD COLUMN "email_encrypted" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "users_email_hash_key" ON "users"("email_hash");
