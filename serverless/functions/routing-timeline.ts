import { createFunction } from '../src/function-wrapper';
import { handleRoutingTimeline } from '../src/handler';

export const handler = createFunction(handleRoutingTimeline);
