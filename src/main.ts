import './styles/main.css';
import { GameEngine } from './game/engine';

const gameCanvas = document.getElementById('game-canvas') as HTMLCanvasElement;
const fxCanvas = document.getElementById('fx-canvas') as HTMLCanvasElement;
const uiRoot = document.getElementById('ui-root') as HTMLElement;

new GameEngine(gameCanvas, fxCanvas, uiRoot);
