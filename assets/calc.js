/*!
 * 여신노트 — 계산 로직 모듈 (assets/calc.js)
 * --------------------------------------------------------------------------
 * 여신심사 로직 학습·테스트용 순수 함수 모음.
 * - 외부 라이브러리 의존 없음 (브라우저 전역 YeoshinCalc / CommonJS module.exports)
 * - 모든 금액의 기준 단위: 내부 계산은 "원"(won), 입력·표시는 "만원"(10,000원)
 * - 가상·일반화된 산식이며 특정 금융기관의 내부 산식·테이블이 아닙니다.
 * - 참고용 시뮬레이션입니다. 실제 심사 결과·법정 규정은 대출 시점 기준
 *   해당 금융기관 및 관계 법령에서 확인해야 합니다.
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.YeoshinCalc = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  var MAN = 10000; // 만원 → 원
  var REPAY_TYPES = ['equal', 'principal', 'bullet'];

  function n(v) {
    if (v === null || v === undefined || v === '') return 0;
    var x = Number(v);
    return isFinite(x) ? x : 0;
  }

  function round(v, digits) {
    var p = Math.pow(10, digits || 0);
    return Math.round(v * p) / p;
  }

  /* ------------------------------------------------------------------------
   * 숫자·금액 표기 도우미
   * ---------------------------------------------------------------------- */
  function commas(value) {
    var s = String(Math.round(Math.abs(value)));
    var out = '';
    for (var i = 0; i < s.length; i++) {
      if (i > 0 && (s.length - i) % 3 === 0) out += ',';
      out += s.charAt(i);
    }
    return (value < 0 ? '-' : '') + out;
  }

  /** 원 단위 금액 → "1,234,567원" (소수점 버림) */
  function fmtWon(won) {
    if (!isFinite(won)) return '-';
    var v = won < 0 ? Math.ceil(won) : Math.floor(won);
    return commas(v) + '원';
  }

  /** 만원 단위 금액 → "2억 1,132만 원" (만원 미만 내림, 음수는 - 표기) */
  function fmtManwon(man) {
    if (!isFinite(man)) return '-';
    var sign = man < 0 ? '-' : '';
    var m = Math.floor(Math.abs(man) + 1e-9);
    var eok = Math.floor(m / 10000);
    var rem = m % 10000;
    var out = '';
    if (eok > 0) out += commas(eok) + '억 ';
    if (rem > 0 || eok === 0) out += commas(rem) + '만 ';
    return sign + out + '원';
  }

  /** 퍼센트 표기: 12.3456 → "12.35%" */
  function fmtPct(pct, digits) {
    var d = digits === undefined ? 2 : digits;
    if (!isFinite(pct)) return '-';
    return round(pct, d).toFixed(d) + '%';
  }

  /* ------------------------------------------------------------------------
   * 1. 상환 공식 (원리금균등 / 원금균등 / 만기일시)
   * ---------------------------------------------------------------------- */

  /** 원리금균등 월 상환액(원, 실수). rate=0이면 원금/개월수. */
  function pmtWon(principalWon, annualRatePct, months) {
    if (months <= 0) return 0;
    var r = annualRatePct / 1200;
    if (r === 0) return principalWon / months;
    var f = Math.pow(1 + r, months);
    return (principalWon * r * f) / (f - 1);
  }

  /**
   * 대출 원금 1원당 "첫 12개월 원리금 합계" 계수 (DSR 연간 상환액 산정용).
   * 금리·만기·상환방식이 고정되면 대출금에 대해 선형(1차 함수)이므로
   * 한도 역산(P = 허용 연상환액 / 계수)이 가능합니다.
   * - equal     : 월 상환액 × 12
   * - principal : 첫 12개월 (월 원금 + 잔액 이자) 합계
   * - bullet    : 연 이자 = 원금 × 월이율 × 12
   */
  function annualDebtFactor(annualRatePct, termYears, repayType) {
    var months = Math.round(n(termYears) * 12);
    if (months <= 0) return 0;
    var r = n(annualRatePct) / 1200;
    var type = REPAY_TYPES.indexOf(repayType) >= 0 ? repayType : 'equal';
    if (type === 'bullet') return 12 * r;
    if (type === 'principal') {
      var bal = 1;
      var pr = 1 / months;
      var total = 0;
      var limit = Math.min(12, months);
      for (var k = 0; k < limit; k++) {
        total += pr + bal * r;
        bal -= pr;
      }
      return total;
    }
    return 12 * pmtWon(1, annualRatePct, months);
  }

  /** 첫 달 상환액(원, 실수): equal=PMT, principal=원금/개월+첫달이자, bullet=첫달이자 */
  function firstPaymentWon(principalWon, annualRatePct, termYears, repayType) {
    var months = Math.round(n(termYears) * 12);
    if (months <= 0) return 0;
    var r = n(annualRatePct) / 1200;
    var type = REPAY_TYPES.indexOf(repayType) >= 0 ? repayType : 'equal';
    if (type === 'bullet') return principalWon * r;
    if (type === 'principal') return principalWon / months + principalWon * r;
    return pmtWon(principalWon, annualRatePct, months);
  }

  /**
   * 회차별 상환 스케줄 생성 (원 단위 정수, 단수처리 규칙 포함)
   *  - 이자: 잔액 × 월이율, 원 미만 절사(Math.floor)
   *  - 원리금균등: 월 상환액(PMT)을 원 단위 반올림, 마지막 회차에서 잔액 전액 정리
   *  - 원금균등: 월 원금 = floor(원금/개월수), 마지막 회차에서 잔액 전액 정리
   *  - 만기일시: 매월 이자만, 마지막 회차에 원금 전액 + 이자
   */
  function buildSchedule(principalWon, annualRatePct, termYears, repayType) {
    var months = Math.round(n(termYears) * 12);
    var type = REPAY_TYPES.indexOf(repayType) >= 0 ? repayType : 'equal';
    var P = Math.round(n(principalWon));
    var r = n(annualRatePct) / 1200;
    var rows = [];
    if (P <= 0 || months <= 0) {
      return { repayType: type, months: months, principalWon: P, rows: [], totalInterest: 0, totalPayment: 0, firstPayment: 0, lastPayment: 0, avgPayment: 0 };
    }
    var bal = P;
    var totalInterest = 0;
    var totalPayment = 0;
    var pmt = type === 'equal' ? Math.round(pmtWon(P, annualRatePct, months) + 1e-9) : 0;
    var prFixed = type === 'principal' ? Math.floor(P / months) : 0;
    for (var i = 1; i <= months; i++) {
      var interest = Math.floor(bal * r + 1e-6); // 부동소수점 오차 보정 후 원 미만 절사
      var principal;
      if (type === 'bullet') {
        principal = i === months ? bal : 0;
      } else if (type === 'principal') {
        principal = i === months ? bal : prFixed;
      } else {
        principal = i === months ? bal : Math.min(bal, pmt - interest);
        if (principal < 0) principal = 0;
      }
      var payment = principal + interest;
      bal -= principal;
      totalInterest += interest;
      totalPayment += payment;
      rows.push({ no: i, principal: principal, interest: interest, payment: payment, balance: bal });
    }
    return {
      repayType: type,
      months: months,
      principalWon: P,
      rows: rows,
      totalInterest: totalInterest,
      totalPayment: totalPayment,
      firstPayment: rows[0].payment,
      lastPayment: rows[rows.length - 1].payment,
      avgPayment: totalPayment / rows.length,
      monthlyPayment: pmt
    };
  }

  /** 스케줄 → CSV 문자열 (테스트 데이터용. 원 단위 정수) */
  function scheduleToCSV(schedule, meta) {
    var head = ['회차', '상환방식', '상환원금(원)', '이자(원)', '월상환액(원)', '잔여원금(원)'];
    var typeLabel = { equal: '원리금균등', principal: '원금균등', bullet: '만기일시' }[schedule.repayType] || schedule.repayType;
    var lines = [];
    if (meta && meta.includeComments !== false) {
      if (meta.principalMan !== undefined) lines.push('# 대출금(만원),' + n(meta.principalMan));
      if (meta.ratePct !== undefined) lines.push('# 연금리(%),' + n(meta.ratePct));
      if (meta.termYears !== undefined) lines.push('# 만기(년),' + n(meta.termYears));
      lines.push('# 상환방식,' + typeLabel);
      lines.push('# 생성,' + (meta.generatedAt || 'yeoshinnote.com'));
    }
    lines.push(head.join(','));
    for (var i = 0; i < schedule.rows.length; i++) {
      var row = schedule.rows[i];
      lines.push([row.no, typeLabel, row.principal, row.interest, row.payment, row.balance].join(','));
    }
    return lines.join('\r\n');
  }

  /* ------------------------------------------------------------------------
   * 2. 스트레스 DSR · 최대 한도 시뮬레이터
   * ---------------------------------------------------------------------- */
  /**
   * @param {Object} input
   *   annualIncomeMan        연소득(만원)
   *   existingAnnualRepayMan 기존 대출 연 원리금 상환액(만원)
   *   ratePct                신규 대출 희망 금리(%)
   *   termYears              만기(년)
   *   repayType              'equal' | 'principal' | 'bullet'
   *   stressPct              스트레스 가산금리(%p)
   *   dsrLimitPct            DSR 기준(%)
   *   testAmountMan          (선택) 검증할 신규 대출액(만원). 비우면 최대 한도로 평가
   */
  function simulateDSR(input) {
    input = input || {};
    var incomeMan = n(input.annualIncomeMan);
    var existingMan = n(input.existingAnnualRepayMan);
    var ratePct = n(input.ratePct);
    var termYears = n(input.termYears);
    var repayType = REPAY_TYPES.indexOf(input.repayType) >= 0 ? input.repayType : 'equal';
    var stressPct = n(input.stressPct);
    var dsrLimitPct = n(input.dsrLimitPct);
    var hasTest = input.testAmountMan !== undefined && input.testAmountMan !== null && input.testAmountMan !== '';
    var testMan = hasTest ? n(input.testAmountMan) : null;

    var appliedRatePct = ratePct + stressPct;
    var incomeWon = incomeMan * MAN;
    var existingWon = existingMan * MAN;
    var allowedAnnualWon = (incomeWon * dsrLimitPct) / 100 - existingWon;

    var factorStress = annualDebtFactor(appliedRatePct, termYears, repayType);
    var factorBase = annualDebtFactor(ratePct, termYears, repayType);

    var feasible = incomeWon > 0 && allowedAnnualWon > 0 && factorStress > 0 && termYears > 0;
    var maxLoanWon = feasible ? allowedAnnualWon / factorStress : 0;
    var maxLoanBaseWon = feasible && factorBase > 0 ? allowedAnnualWon / factorBase : 0;
    var reductionWon = Math.max(0, maxLoanBaseWon - maxLoanWon);
    var reductionPct = maxLoanBaseWon > 0 ? (reductionWon / maxLoanBaseWon) * 100 : 0;

    var mode = testMan !== null && testMan > 0 ? 'test' : 'max';
    var evalAmountWon = mode === 'test' ? testMan * MAN : maxLoanWon;

    var evalAnnualNewWon = evalAmountWon * factorStress;
    var evalTotalAnnualWon = existingWon + evalAnnualNewWon;
    var dsrPct = incomeWon > 0 ? (evalTotalAnnualWon / incomeWon) * 100 : null;

    var state = 'none';
    if (dsrPct !== null) {
      if (dsrPct > dsrLimitPct + 1e-9) state = 'over';
      else if (dsrPct > dsrLimitPct * 0.7 + 1e-9) state = 'caution';
      else state = 'safe';
    }

    var evalFirstMonthNewWon = firstPaymentWon(evalAmountWon, appliedRatePct, termYears, repayType);
    var maxFirstMonthNewWon = firstPaymentWon(maxLoanWon, appliedRatePct, termYears, repayType);
    var existingMonthlyWon = existingWon / 12;

    var zeroReason = '';
    if (incomeMan <= 0) zeroReason = '연소득이 0원이면 DSR 한도를 산출할 수 없습니다.';
    else if (termYears <= 0 || factorStress <= 0) zeroReason = '만기·금리 조건을 확인해 주세요.';
    else if (allowedAnnualWon <= 0) zeroReason = '기존 대출의 연 상환액만으로 이미 DSR 기준(소득 × 기준)에 도달해 신규 한도가 0원입니다.';

    return {
      incomeMan: incomeMan,
      existingMan: existingMan,
      ratePct: ratePct,
      stressPct: stressPct,
      appliedRatePct: appliedRatePct,
      termYears: termYears,
      repayType: repayType,
      dsrLimitPct: dsrLimitPct,
      allowedAnnualWon: allowedAnnualWon,
      factorStress: factorStress,
      factorBase: factorBase,
      maxLoanWon: maxLoanWon,
      maxLoanBaseWon: maxLoanBaseWon,
      reductionWon: reductionWon,
      reductionPct: reductionPct,
      mode: mode,
      testAmountMan: testMan,
      evalAmountWon: evalAmountWon,
      evalAnnualNewWon: evalAnnualNewWon,
      evalTotalAnnualWon: evalTotalAnnualWon,
      evalFirstMonthNewWon: evalFirstMonthNewWon,
      evalTotalMonthlyWon: evalFirstMonthNewWon + existingMonthlyWon,
      maxFirstMonthNewWon: maxFirstMonthNewWon,
      maxTotalMonthlyWon: maxFirstMonthNewWon + existingMonthlyWon,
      existingMonthlyWon: existingMonthlyWon,
      dsrPct: dsrPct,
      state: state,
      zeroReason: zeroReason
    };
  }

  /* ------------------------------------------------------------------------
   * 3. LTV · 방공제 규칙 시뮬레이터
   * ---------------------------------------------------------------------- */

  /** 주택임대차보호법 시행령 기준 지역별 최우선변제 소액임차보증금(방공제, 1개 기준) */
  var DEPOSIT_RULES = [
    { key: 'seoul', label: '서울특별시', amountMan: 5500 },
    { key: 'metro', label: '과밀억제권역(서울 제외)·세종·용인·화성·김포', amountMan: 4800 },
    { key: 'city', label: '광역시(과밀억제권역·군 지역 제외)·안산·광주(경기)·파주·이천·평택', amountMan: 2800 },
    { key: 'other', label: '그 밖의 지역', amountMan: 2500 }
  ];

  /** 1주택 유상취득 취득세율(%) — 6억 이하 1%, 6~9억 누진(소수 넷째 자리 반올림), 9억 초과 3% */
  function acquisitionTaxRatePct(priceMan) {
    var p = n(priceMan);
    if (p <= 0) return 0;
    if (p <= 60000) return 1.0;
    if (p <= 90000) {
      var eok = p / 10000;
      var frac = (eok * 2) / 3 - 3; // %
      frac = frac / 100; // 소수(fraction)로 변환
      frac = Math.round(frac * 10000) / 10000; // 소수점 다섯째 자리 반올림 → 넷째 자리
      return frac * 100;
    }
    return 3.0;
  }

  /** 주택 매매 중개보수 상한요율(%) — 공인중개사법 시행규칙 별표1 */
  function brokerFeeRatePct(priceMan) {
    var p = n(priceMan);
    if (p <= 0) return 0;
    if (p < 5000) return 0.6;
    if (p < 20000) return 0.5;
    if (p < 90000) return 0.4;
    if (p < 120000) return 0.5;
    if (p < 150000) return 0.6;
    return 0.7;
  }

  /** 중개보수 상한액(원). 5천만 미만 25만 원, 5천만~2억 미만 80만 원 한도 적용 */
  function brokerFeeMaxWon(priceMan) {
    var p = n(priceMan);
    if (p <= 0) return 0;
    var fee = p * MAN * brokerFeeRatePct(p) / 100;
    if (p < 5000) return Math.min(fee, 250000);
    if (p < 20000) return Math.min(fee, 800000);
    return fee;
  }

  /**
   * @param {Object} input
   *   priceMan          주택가격(만원)
   *   ltvPct            LTV 비율(%)
   *   seniorDepositMan  소액임차보증금(방공제, 만원) — 선택
   *   cashMan           보유 현금(만원) — 선택
   *   guaranteeCapMan   보증기관 보증한도(만원) — 선택
   *   priceCapMode      'none' | 'auto' (수도권·규제지역 가액분기 한도: 15억↓ 6억 / 25억↓ 4억 / 초과 2억)
   */
  function simulateLTV(input) {
    input = input || {};
    var priceMan = Math.max(0, n(input.priceMan));
    var ltvPct = n(input.ltvPct);
    var bangInMan = Math.max(0, n(input.seniorDepositMan));
    var cashMan = Math.max(0, n(input.cashMan));
    var guaranteeMan = Math.max(0, n(input.guaranteeCapMan));
    var capMode = input.priceCapMode === 'auto' ? 'auto' : 'none';

    var bangCapMan = priceMan * 0.5; // 소액보증금 합계는 담보가치의 50% 한도
    var bangAppliedMan = Math.min(bangInMan, bangCapMan); // 초과분은 잘림
    var ltvLimitMan = (priceMan * ltvPct) / 100;
    var afterBangMan = Math.max(0, ltvLimitMan - bangAppliedMan);

    var priceCapMan = null;
    if (capMode === 'auto' && priceMan > 0) {
      if (priceMan <= 150000) priceCapMan = 60000;
      else if (priceMan <= 250000) priceCapMan = 40000;
      else priceCapMan = 20000;
    }

    var candidates = [afterBangMan];
    if (priceCapMan !== null) candidates.push(priceCapMan);
    if (guaranteeMan > 0) candidates.push(guaranteeMan);
    var maxLoanMan = Math.max(0, Math.min.apply(null, candidates));

    var acqRatePct = acquisitionTaxRatePct(priceMan);
    var acqTaxMan = (priceMan * acqRatePct) / 100;
    var localEduMan = acqTaxMan * 0.1; // 지방교육세 = 취득세율 × 10%
    var brokerRatePct = brokerFeeRatePct(priceMan);
    var brokerMan = brokerFeeMaxWon(priceMan) / MAN;
    var costMan = acqTaxMan + localEduMan + brokerMan;
    var downPaymentMan = Math.max(0, priceMan - maxLoanMan);
    var ownEquityMan = downPaymentMan + costMan; // 총 필요 자기자본
    var gapMan = cashMan > 0 ? cashMan - ownEquityMan : null;

    return {
      priceMan: priceMan,
      ltvPct: ltvPct,
      bangInMan: bangInMan,
      bangCapMan: bangCapMan,
      bangAppliedMan: bangAppliedMan,
      bangTruncated: bangInMan > bangCapMan,
      ltvLimitMan: ltvLimitMan,
      afterBangMan: afterBangMan,
      priceCapMan: priceCapMan,
      guaranteeMan: guaranteeMan,
      maxLoanMan: maxLoanMan,
      acqRatePct: acqRatePct,
      acqTaxMan: acqTaxMan,
      localEduMan: localEduMan,
      brokerRatePct: brokerRatePct,
      brokerMan: brokerMan,
      costMan: costMan,
      downPaymentMan: downPaymentMan,
      ownEquityMan: ownEquityMan,
      cashMan: cashMan,
      gapMan: gapMan
    };
  }

  return {
    MAN: MAN,
    REPAY_TYPES: REPAY_TYPES,
    DEPOSIT_RULES: DEPOSIT_RULES,
    commas: commas,
    fmtWon: fmtWon,
    fmtManwon: fmtManwon,
    fmtPct: fmtPct,
    pmtWon: pmtWon,
    annualDebtFactor: annualDebtFactor,
    firstPaymentWon: firstPaymentWon,
    buildSchedule: buildSchedule,
    scheduleToCSV: scheduleToCSV,
    simulateDSR: simulateDSR,
    acquisitionTaxRatePct: acquisitionTaxRatePct,
    brokerFeeRatePct: brokerFeeRatePct,
    brokerFeeMaxWon: brokerFeeMaxWon,
    simulateLTV: simulateLTV
  };
});
