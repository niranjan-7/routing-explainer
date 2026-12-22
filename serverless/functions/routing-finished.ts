import { createFunction } from '../src/function-wrapper';
import { handleRoutingFinished } from '../src/handler';

export const handler = createFunction(handleRoutingFinished);
