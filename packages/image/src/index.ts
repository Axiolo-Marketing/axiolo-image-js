/**
 * Client for the Axiolo image compression API. Node.js only.
 *
 * For transform URLs in browser code, import `@axiolo/image/url`. For signed URLs on the
 * server, import `@axiolo/image/sign`.
 *
 * @module
 */
export { createClient, PDF_PRESETS, USER_AGENT } from './client.js';
export {
  COPY_SET_UNITS,
  DEFAULT_BASE_URL,
  MAX_WIDTHS_PER_SET,
  SETTINGS_URL,
} from './constants.js';
export { AxioloError, isAxioloError } from './errors.js';
export type { AxioloErrorCode, AxioloErrorDetails } from './errors.js';
export type {
  AxioloClient,
  CacheStatus,
  ClientOptions,
  CompressOptions,
  CompressPdfOptions,
  CompressPdfResult,
  CompressResult,
  CompressVariantsOptions,
  CompressVariantsResult,
  Fit,
  OutputFormat,
  PdfPreset,
  VariantCopy,
  VariantOutputFormat,
  VariantSet,
} from './types.js';
export { detectFormat, isAnimated } from './format.js';
export type { DetectedFormat } from './format.js';
export { sha256Hex } from './hash.js';
export { writeFileAtomic } from './cache.js';
export { imageSize } from './size.js';
export type { ImageSize } from './size.js';
export { formatBytes, savedPercent } from './bytes.js';
export {
  clearRegisteredOutputs,
  isRegisteredOutput,
  registerOutput,
} from './registry.js';
export {
  FATAL_ERROR_CODES,
  fileKind,
  findFiles,
  optimizeFile,
  optimizeFiles,
  OutputManifest,
  passId,
  summarizeResults,
  walkFiles,
} from './files.js';
export type {
  FileKind,
  FileResult,
  FileStatus,
  FileTotals,
  FindFilesOptions,
  OptimizeFileOptions,
  OptimizeFilesOptions,
} from './files.js';
export { VERSION } from './version.js';
