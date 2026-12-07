/**
 * The off-box bucket settings, read once from the environment (durability-roadmap M4, 4.1). The
 * backup, restore and Litestream scripts build their stores from them. Nothing is off-box when
 * `ALINEOD_BACKUP_BUCKET` is not set.
 */
import {
  BACKUP_ACCESS_KEY_ID,
  BACKUP_BUCKET,
  BACKUP_ENDPOINT,
  BACKUP_PREFIX,
  BACKUP_REGION,
  BACKUP_SECRET_ACCESS_KEY,
  INSTANCE_ID,
} from "../../config";
import type { OffboxConfig } from "../ops/offbox";

/** The bucket settings from the environment. */
export const offboxConfig: OffboxConfig = {
  bucket: BACKUP_BUCKET,
  prefix: BACKUP_PREFIX,
  instanceId: INSTANCE_ID,
  endpoint: BACKUP_ENDPOINT,
  region: BACKUP_REGION,
  accessKeyId: BACKUP_ACCESS_KEY_ID,
  secretAccessKey: BACKUP_SECRET_ACCESS_KEY,
};
