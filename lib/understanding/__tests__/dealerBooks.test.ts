import { bookDealerClose, commissionForClose, dealerNetIncome, gallonRateForStore, listedSale, storeCashFromPayload } from '../dealerBooks';

describe('dealer close from the Dec 7 photos', () => {
  it('pays Rockaway 16 cents a gallon and keeps credit plus cash as the sale', () => {
    const day = bookDealerClose({
      credit: 156,
      cashOnHand: 1000,
      insideCash: 71,
      gallons: 1451,
      paidFromCash: 875,
      perGallon: 0.16,
    });
    expect(day.sales).toBe(1156);
    expect(day.commission).toBe(232.16);
    expect(day.deposit).toBe(54);
    expect(day.income).toBe(459.16);
  });

  it('pays Denville 15 cents a gallon', () => {
    const day = bookDealerClose({
      credit: 5,
      cashOnHand: 626,
      insideCash: 0,
      gallons: 764,
      paidFromCash: 850,
      perGallon: 0.15,
    });
    expect(day.sales).toBe(631);
    expect(day.commission).toBe(114.6);
    expect(day.deposit).toBe(-224);
    expect(gallonRateForStore('Denville Exxon', null)).toBeNull();
  });

  it('uses only the rate saved on the store', () => {
    expect(gallonRateForStore('Rockaway', 0.2)).toBe(0.2);
    expect(gallonRateForStore('Rockaway', null)).toBeNull();
    expect(gallonRateForStore('Test-Store', null)).toBeNull();
  });

  it('lists typed cash as store cash and pays commission only when gallons are filed', () => {
    expect(storeCashFromPayload({ cash: 113, text_report: { cashSales: 113 } })).toBe(113);
    expect(storeCashFromPayload({ cash: 1113.01, inside_cash: 118 })).toBe(118);
    expect(commissionForClose({ gallons: 0, fuel_sales: 1331 }, 0.16)).toBeNull();
    expect(commissionForClose({ gallons: 2706.55 }, 0.16)).toBe(433.05);
    const typed = listedSale({
      cash: 113,
      card: 130,
      gallons: 0,
      deposit: 1574,
      fuel_sales: 1331,
      text_report: { cashSales: 113, cardSales: 130 },
    });
    expect(typed).toMatchObject({ gallons: null, credit: 130, cash: 113, storeCash: 113, storeCredit: 130, deposit: 1574 });
    const tender = listedSale({ cash: 1113.01, card: 323, inside_cash: 118, gallons: 2706.55, deposit: 1 });
    expect(tender.gallons).toBe(2706.55);
    expect(tender.storeCash).toBe(118);
    expect(tender.storeCredit).toBe(323);
    expect(tender.deposit).toBe(995.01);
  });

  it('nets inside sales and commission against bills and expenses', () => {
    const rockaway = bookDealerClose({
      credit: 156,
      cashOnHand: 1657.07,
      insideCash: 71,
      gallons: 1451,
      paidFromCash: 875,
      perGallon: 0.16,
    });
    expect(dealerNetIncome({
      credit: rockaway.credit,
      insideCash: rockaway.insideCash,
      commission: rockaway.commission,
      buying: 0,
      expenses: rockaway.paidFromCash,
    })).toBe(-415.84);
  });
});
