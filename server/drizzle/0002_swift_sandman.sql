ALTER TABLE "shipment_exceptions" ADD COLUMN "root_cause" text;--> statement-breakpoint
ALTER TABLE "shipment_exceptions" ADD COLUMN "root_cause_note" text;--> statement-breakpoint
ALTER TABLE "shipment_exceptions" ADD COLUMN "root_cause_tagged_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "shipment_exceptions" ADD COLUMN "root_cause_tagged_by" uuid;--> statement-breakpoint
CREATE INDEX "shipment_exceptions_org_root_cause_idx" ON "shipment_exceptions" USING btree ("organization_id","root_cause");