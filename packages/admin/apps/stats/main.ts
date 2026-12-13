import { startView } from '../shared/mount';
import { statsView } from './view';

startView(window, 'stats', statsView);
