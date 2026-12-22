import { createFunction } from '../src/function-wrapper';
import { handleRoutingWhatIf } from '../src/handler';

export const handler = createFunction(handleRoutingWhatIf);
