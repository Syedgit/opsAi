import type { BusinessPriorities, StoreType } from './tasks/storeSetup';

/**
 * One place that decides what a location gets from the product, by business category:
 * dashboard tabs, onboarding steps (vendors, close samples, fuel), and shop-only services.
 * Starter tasks stay in presetsForStore — they already filter by type.
 *
 * Hours can be scheduled. Pay is never part of this.
 */
export type DashboardModules = {
  money: boolean;
  fuel: boolean;
  orders: boolean;
  /** C-store vendor catalog (HLA / cigarettes). Not a real-estate or office step. */
  vendors: boolean;
  schedules: boolean;
  tasks: boolean;
  inspection: boolean;
  /** Daily close / invoice wording to teach the reader. */
  samples: boolean;
  fuelOption: boolean;
  /** Gmail rules that text the owner. Not a dashboard tab. */
  emailAlerts: boolean;
};

const NO_TILL: DashboardModules = {
  money: false,
  fuel: false,
  orders: false,
  vendors: false,
  schedules: true,
  tasks: true,
  inspection: false,
  samples: false,
  fuelOption: false,
  emailAlerts: true,
};

const SHOP: DashboardModules = {
  money: true,
  fuel: false,
  orders: true,
  vendors: true,
  schedules: true,
  tasks: true,
  inspection: false,
  samples: true,
  fuelOption: true,
  emailAlerts: true,
};

/** No cash-register dashboard: office, shipping, realty, personal. */
const DESK: StoreType[] = ['office', 'shipping', 'real_estate', 'personal', 'clinic'];

export function isDeskBusiness(storeType: StoreType | null | undefined): boolean {
  return Boolean(storeType && DESK.includes(storeType));
}

/** Dated stickers (enjoy by / use by). A shop stocks them. A daycare, UPS counter, office, or salon does not. */
const PRODUCT_DATE_TYPES: StoreType[] = ['seven_eleven', 'convenience', 'gas_station'];

export function tracksProductDates(storeType: StoreType | null | undefined): boolean {
  if (!storeType) return false;
  return PRODUCT_DATE_TYPES.includes(storeType);
}

// Reserved for private customer/work records; omit from generic record feeds before pagination.
export const CUSTOMER_WORK_SENDER = 'web:service';

// Legacy "appointments" can include clinics. Never opt it into customer records.
export function customerWorkspace(type?: StoreType | null): 'customers' | 'projects' | null {
  if (type === 'barber') return 'customers';
  if (type === 'construction' || type === 'handyman' || type === 'other') return 'projects';
  return null;
}

/** True when onboarding should ask for HLA-style vendors or a close/invoice sample. */
export function needsShopOnboarding(modules: Pick<DashboardModules, 'vendors' | 'samples'>): boolean {
  return modules.vendors === true || modules.samples === true;
}

export function dashboardModules(
  storeType: StoreType | null,
  fuel = false,
  priorities?: BusinessPriorities | null,
): DashboardModules {
  const base = modulesForType(storeType, fuel);
  if (!priorities) return base;
  return {
    ...base,
    money: priorities.finances,
    inspection: priorities.inspection && storeType === 'seven_eleven',
    schedules: priorities.schedules,
    emailAlerts: priorities.emailAlerts,
  };
}

function modulesForType(storeType: StoreType | null, fuel: boolean): DashboardModules {
  if (storeType === 'office' || storeType === 'real_estate' || storeType === 'personal') {
    return { ...NO_TILL };
  }
  if (storeType === 'shipping') {
    return { ...NO_TILL, orders: true };
  }
  if (storeType === 'clinic') return { ...NO_TILL };
  if (storeType && ['appointments', 'other', 'barber', 'handyman', 'construction', 'food_service'].includes(storeType)) {
    return {
      money: true,
      fuel: false,
      orders: false,
      vendors: false,
      schedules: true,
      tasks: true,
      inspection: false,
      samples: true,
      fuelOption: false,
      emailAlerts: true,
    };
  }
  const shop = storeType === 'seven_eleven' || storeType === 'convenience' || storeType === 'gas_station' || storeType === null;
  return {
    ...SHOP,
    money: shop,
    fuel: Boolean(fuel || storeType === 'gas_station'),
    inspection: storeType === 'seven_eleven',
  };
}
