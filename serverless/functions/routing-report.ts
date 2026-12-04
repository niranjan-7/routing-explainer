import { createFunction } from '../src/function-wrapper';
import { handleRoutingReport } from '../src/handler';

export const handler = createFunction(handleRoutingReport);
