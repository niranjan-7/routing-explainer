import { createFunction } from '../src/function-wrapper';
import { handleRoutingGaps } from '../src/handler';

export const handler = createFunction(handleRoutingGaps);
