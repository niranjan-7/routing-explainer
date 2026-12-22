import { createFunction } from '../src/function-wrapper';
import { handleRoutingOverview } from '../src/handler';

export const handler = createFunction(handleRoutingOverview);
