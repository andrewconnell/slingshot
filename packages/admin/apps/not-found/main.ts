import { startView } from '../shared/mount';
import { notFoundView } from './view';

startView(window, 'not-found', notFoundView);
