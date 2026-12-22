import { createFunction } from '../src/function-wrapper';
import { handleRoutingLint } from '../src/handler';

export const handler = createFunction(handleRoutingLint);
