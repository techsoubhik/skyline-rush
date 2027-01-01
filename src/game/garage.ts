/**
 * Config-driven Garage & Car Selection module.
 * Reads all cars from `GARAGE_CARS` in `socialConfig.ts` so adding cars later
 * only requires appending a new entry to that config array.
 */

import { GARAGE_CARS, SOCIAL_CONFIG, getCarById, type GarageCarDef } from './socialConfig';

export type GarageContext = 'menu' | 'pre_single' | 'lobby';

export interface GarageCallbacks {
  onSelectCar: (carId: string) => void;
  onConfirmRace: (carId: string) => void;
  onRevTest?: (audioProfileId: string) => void;
  onClose: (context: GarageContext) => void;
}

function renderCarSilhouette(car: GarageCarDef): string {
  if (car.id === 'countach-lpi-800-4') {
    // Low Italian wedge silhouette inspired by the Countach LPI 800-4
    return `<svg viewBox="0 0 180 72" fill="none" aria-hidden="true">
      <ellipse cx="90" cy="60" rx="76" ry="7" fill="rgba(0,0,0,0.45)"/>
      <path d="M14 48l16-6 36-16 32-4 32 10 24 8 12 6v6H14v-4Z" fill="${car.defaultBodyCss}" stroke="#cbd5e1" stroke-width="2" stroke-linejoin="round"/>
      <path d="M62 28l34-4 28 8-14 4H66l-4-8Z" fill="#0b1322" opacity="0.9"/>
      <path d="M146 39l16 5-4 3-12-4" fill="#24f0ff"/>
      <rect x="16" y="42" width="12" height="4" rx="1.5" fill="#ff3b4e"/>
      <circle cx="50" cy="52" r="11" fill="#0b1322" stroke="#cbd5e1" stroke-width="3"/>
      <circle cx="50" cy="52" r="5" fill="#94a3b8"/>
      <circle cx="134" cy="52" r="11" fill="#0b1322" stroke="#cbd5e1" stroke-width="3"/>
      <circle cx="134" cy="52" r="5" fill="#94a3b8"/>
    </svg>`;
  }
  return `<svg viewBox="0 0 180 72" fill="none" aria-hidden="true">
    <ellipse cx="90" cy="60" rx="74" ry="7" fill="rgba(0,0,0,0.45)"/>
    <path d="M18 46l12-12 28-4 22-14h42l22 14 20 6 4 10v6H18v-6Z" fill="${car.defaultBodyCss}" stroke="#f6f8fc" stroke-width="2" stroke-linejoin="round"/>
    <path d="M62 30l18-10h34l16 10H62Z" fill="#0b1322" opacity="0.88"/>
    <path d="M22 36l-8-8h10l6 8" fill="#111827" stroke="#24f0ff" stroke-width="1.5"/>
    <rect x="148" y="38" width="16" height="4" rx="2" fill="#24f0ff"/>
    <rect x="20" y="39" width="12" height="4" rx="2" fill="#ff3b4e"/>
    <circle cx="52" cy="52" r="11" fill="#0b1322" stroke="#cbd5e1" stroke-width="3"/>
    <circle cx="52" cy="52" r="5" fill="${car.defaultBodyCss}"/>
    <circle cx="132" cy="52" r="11" fill="#0b1322" stroke="#cbd5e1" stroke-width="3"/>
    <circle cx="132" cy="52" r="5" fill="${car.defaultBodyCss}"/>
  </svg>`;
}

export class GarageUI {
  private el: HTMLElement;
  private kickerEl: HTMLElement;
  private listEl: HTMLElement;
  private actionBtn: HTMLButtonElement;
  private cb: GarageCallbacks;

  private context: GarageContext = 'menu';
  private selectedCarId: string = SOCIAL_CONFIG.defaultCarId;

  constructor(parent: HTMLElement, cb: GarageCallbacks) {
    this.cb = cb;

    this.el = document.createElement('section');
    this.el.className = 'overlay overlay-center';
    this.el.id = 'garage-overlay';
    this.el.setAttribute('aria-label', 'Garage');
    this.el.innerHTML = `
      <div class="modal-card sr-wide-card">
        <div class="modal-header sr-header-row">
          <div>
            <span class="modal-kicker" id="garage-kicker">Vehicle Bay</span>
            <h2 class="modal-title">GARAGE</h2>
          </div>
          <button type="button" class="secondary-btn small-btn" id="btn-garage-back"><span>BACK</span></button>
        </div>

        <div class="sr-car-list" id="garage-car-list"></div>

        <div class="modal-actions">
          <button type="button" class="cta-btn" id="btn-garage-confirm"><span>DONE</span></button>
        </div>
      </div>
    `;
    parent.appendChild(this.el);

    this.kickerEl = this.el.querySelector('#garage-kicker')!;
    this.listEl = this.el.querySelector('#garage-car-list')!;
    this.actionBtn = this.el.querySelector('#btn-garage-confirm')!;

    this.listEl.addEventListener('click', (e) => {
      const revBtn = (e.target as HTMLElement).closest('[data-rev-profile]') as HTMLButtonElement | null;
      if (revBtn) {
        e.stopPropagation();
        const pid = revBtn.dataset.revProfile;
        if (pid) this.cb.onRevTest?.(pid);
        return;
      }
      const btn = (e.target as HTMLElement).closest('[data-car-id]') as HTMLElement | null;
      if (!btn) return;
      const carId = btn.dataset.carId;
      if (!carId) return;
      this.selectedCarId = carId;
      this.renderCars();
      this.cb.onSelectCar(carId);
    });

    this.actionBtn.addEventListener('click', () => {
      const car = getCarById(this.selectedCarId);
      this.hide();
      if (this.context === 'pre_single') {
        this.cb.onConfirmRace(car.id);
      } else {
        this.cb.onClose(this.context);
      }
    });

    this.el.querySelector('#btn-garage-back')!.addEventListener('click', () => {
      this.hide();
      this.cb.onClose(this.context);
    });
  }

  private renderCars(): void {
    const statBar = (label: string, val: number) => `
      <div class="sr-stat-bar">
        <span class="sr-stat-bar-label">${label}</span>
        <div class="sr-stat-track"><div class="sr-stat-fill" style="width:${Math.max(0, Math.min(100, val))}%"></div></div>
        <span class="sr-stat-num">${val}</span>
      </div>
    `;

    this.listEl.innerHTML = GARAGE_CARS.map((car: GarageCarDef) => {
      const selected = car.id === this.selectedCarId;
      return `
        <div class="sr-car-card${selected ? ' is-selected' : ''}" data-car-id="${car.id}">
          <div class="sr-car-preview" style="--car-body:${car.defaultBodyCss}">
            ${renderCarSilhouette(car)}
            <span class="sr-car-badge${selected ? ' is-active' : ''}">${selected ? 'SELECTED' : car.price === 0 ? 'UNLOCKED' : `${car.price} CR`}</span>
          </div>
          <div class="sr-car-info">
            <div class="sr-car-title">${car.name}</div>
            <div class="sr-car-sub">${car.subtitle} · <em>${car.unlockRule}</em></div>
            <div class="sr-stat-bars">
              ${statBar('SPD', car.stats.speed)}
              ${statBar('ACC', car.stats.accel)}
              ${statBar('HND', car.stats.handling)}
              ${statBar('DRF', car.stats.drift)}
            </div>
            <div class="sr-car-actions">
              <button type="button" class="secondary-btn small-btn sr-select-btn" data-car-id="${car.id}">
                <span>${selected ? 'SELECTED' : 'SELECT CAR'}</span>
              </button>
              <button type="button" class="secondary-btn small-btn sr-rev-btn" data-rev-profile="${car.audioProfileId}">
                <span>REV TEST</span>
              </button>
            </div>
          </div>
        </div>
      `;
    }).join('');
  }

  public show(context: GarageContext, currentCarId: string): void {
    this.context = context;
    this.selectedCarId = getCarById(currentCarId).id;
    this.kickerEl.textContent =
      context === 'pre_single'
        ? 'Select Your Ride Before Start'
        : context === 'lobby'
          ? 'Multiplayer Loadout'
          : 'Vehicle Bay';
    const span = this.actionBtn.querySelector('span');
    if (span) {
      span.textContent =
        context === 'pre_single' ? 'START RACE' : context === 'lobby' ? 'USE IN LOBBY' : 'DONE';
    }
    this.renderCars();
    this.el.classList.add('is-visible');
  }

  public hide(): void {
    this.el.classList.remove('is-visible');
  }
}
