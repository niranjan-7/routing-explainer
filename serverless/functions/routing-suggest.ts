import { createFunction } from '../src/function-wrapper';
import { handleRoutingSuggest } from '../src/handler';

export const handler = createFunction(handleRoutingSuggest);
