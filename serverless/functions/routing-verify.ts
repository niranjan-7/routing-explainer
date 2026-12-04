import { createFunction } from '../src/function-wrapper';
import { handleRoutingVerify } from '../src/handler';

export const handler = createFunction(handleRoutingVerify);
