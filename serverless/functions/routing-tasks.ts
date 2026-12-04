import { createFunction } from '../src/function-wrapper';
import { handleRoutingTasks } from '../src/handler';

export const handler = createFunction(handleRoutingTasks);
