import { createFunction } from '../src/function-wrapper';
import { handleRoutingWorkflows } from '../src/handler';

export const handler = createFunction(handleRoutingWorkflows);
