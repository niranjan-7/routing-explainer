import { createFunction } from '../src/function-wrapper';
import { handleRoutingHistory } from '../src/handler';

export const handler = createFunction(handleRoutingHistory);
