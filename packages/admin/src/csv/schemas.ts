import { z } from '@hono/zod-openapi';
import { LINK_FILTER_SHAPE } from '../links/schemas';

// The most links one export holds.
export const CSV_EXPORT_MAX_LINKS = 1000;

// GET /bulk/export: the search filters, without paging.
export const CsvExportQuery = z.object(LINK_FILTER_SHAPE).openapi('CsvExportQuery');
