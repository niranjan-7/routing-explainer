import { createFunction } from '../src/function-wrapper';
import { handleRoutingMap } from '../src/handler';

export const handler = createFunction(handleRoutingMap);
