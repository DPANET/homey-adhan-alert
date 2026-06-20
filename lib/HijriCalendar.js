'use strict';

const { toHijri } = require('hijri-date/lib/safe');

class HijriCalendar {
  _h() { return toHijri(new Date()); }

  isRamadan()      { return this._h().getMonth() === 9;  }
  isShawwal()      { return this._h().getMonth() === 10; }
  isDhulHijjah()   { return this._h().getMonth() === 12; }
  isLaylahAlQadr() {
    const h = this._h();
    return h.getMonth() === 9 && [21, 23, 25, 27, 29].includes(h.getDate());
  }
  isEidAlFitr()  { const h = this._h(); return h.getMonth() === 10 && h.getDate() === 1;  }
  isEidAlAdha()  { const h = this._h(); return h.getMonth() === 12 && h.getDate() === 10; }

  todayInfo() {
    const h = this._h();
    return {
      day:   h.getDate(),
      month: h.getMonth(),
      year:  h.getFullYear(),
      isRamadan:     this.isRamadan(),
      isLaylahAlQadr: this.isLaylahAlQadr(),
      isEidAlFitr:   this.isEidAlFitr(),
      isEidAlAdha:   this.isEidAlAdha(),
    };
  }
}

module.exports = HijriCalendar;
