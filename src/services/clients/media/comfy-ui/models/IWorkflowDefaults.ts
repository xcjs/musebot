import { IWorkflowMetadata } from './IWorkflowMetadata.js';
import { SerializableRenderRequest } from './SerializableRenderRequest.js';

export interface IWorkflowDefaults {
  $musebotDefaults: SerializableRenderRequest & {
    metadata?: IWorkflowMetadata;
  };
}
