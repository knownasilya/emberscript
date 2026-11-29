import counter from '../../../examples/counter.gx?raw';
import components from '../../../examples/components.gx?raw';
import profile from '../../../examples/profile.gx?raw';
import todos from '../../../examples/todos.gx?raw';
import clock from '../../../examples/clock.gx?raw';
import resources from '../../../examples/resources.gx?raw';
import forms from '../../../examples/forms.gx?raw';
import feedback from '../../../examples/feedback.gx?raw';
import directory from '../../../examples/directory.gx?raw';
import mistakes from '../../../examples/mistakes.gx?raw';

export interface Example {
  id: string;
  title: string;
  source: string;
}

export const EXAMPLES: Example[] = [
  { id: 'counter', title: 'Counter: sources and equations', source: counter },
  { id: 'components', title: 'Components, props and children', source: components },
  { id: 'profile', title: 'Loading data with WarpDrive', source: profile },
  { id: 'todos', title: 'Todos: create, save, destroy', source: todos },
  { id: 'clock', title: 'Effects', source: clock },
  { id: 'resources', title: 'Cells and resources', source: resources },
  { id: 'forms', title: 'Forms: bind and match', source: forms },
  { id: 'feedback', title: 'State machines (XState)', source: feedback },
  { id: 'directory', title: 'Services and concurrency', source: directory },
  { id: 'mistakes', title: 'What the checker refuses', source: mistakes },
];
