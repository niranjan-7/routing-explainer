import { createFunction } from '../src/function-wrapper';
import { handleRoutingTryWorkflow } from '../src/handler';

export const handler = createFunction(handleRoutingTryWorkflow);
