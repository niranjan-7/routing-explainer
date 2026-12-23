import { createFunction } from '../src/function-wrapper';
import { handleRoutingTryPast } from '../src/handler';

export const handler = createFunction(handleRoutingTryPast);
