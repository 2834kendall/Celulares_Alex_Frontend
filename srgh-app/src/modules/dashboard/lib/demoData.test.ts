import { describe, expect, it } from 'vitest'
import {
  DEMO_ABSENCES,
  DEMO_ATTENDANCE,
  DEMO_CONTRACTS,
  DEMO_MONTH,
  DEMO_MY_DAY,
  DEMO_RECRUITMENT,
  DEMO_SETTLEMENTS,
  DEMO_TEAM,
  demoEvaluations,
  demoMyAbsences,
  demoMyWeek,
  demoPayroll,
  demoPeople,
  demoWeekSchedule,
} from './demoData'

describe('demoPeople', () => {
  it('builds birthdays, anniversaries and recent hires anchored to today', () => {
    const summary = demoPeople('2026-10-07')
    const teamTotal = DEMO_TEAM.reduce((sum, branch) => sum + branch.count, 0)

    expect(summary.todayIso).toBe('2026-10-07')
    expect(summary.activeCount).toBe(teamTotal)

    expect(summary.birthdays).toHaveLength(12)
    expect(summary.birthdays[0]).toMatchObject({
      daysUntil: 0,
      nombre: 'Valeria Mora Solís',
    })
    expect(summary.birthdays.every((person) => person.id < 0)).toBe(true)
    expect(summary.birthdays.map((person) => person.daysUntil)).toEqual(
      [...summary.birthdays].map((person) => person.daysUntil).sort((a, b) => a - b)
    )

    expect(summary.anniversaries).toHaveLength(12)
    expect(summary.anniversaries.every((person) => person.id < 0 && person.years >= 1)).toBe(true)
    expect(summary.anniversaries.map((person) => person.daysUntil)).toEqual(
      [...summary.anniversaries].map((person) => person.daysUntil).sort((a, b) => a - b)
    )

    expect(summary.newHires).toHaveLength(3)
    expect(summary.newHires.map((person) => person.daysAgo)).toEqual([6, 23, 40])
  })
})

describe('demoPayroll', () => {
  it('rolls over to December of the previous year in January first quincena', () => {
    const payroll = demoPayroll('2026-01-10')

    expect(payroll.pending).toBe(3)
    expect(payroll.overdue).toBe(2)
    expect(payroll.current).toMatchObject({
      mes: 1,
      anio: 2026,
      quincena: 1,
      day: 10,
      totalDays: 15,
      estado: 'borrador',
      atrasado: false,
      totalEmpleados: 48,
    })
    expect(payroll.others).toEqual([
      { id: -2, mes: 12, anio: 2025, quincena: 2, atrasado: true },
      { id: -3, mes: 12, anio: 2025, quincena: 1, atrasado: true },
    ])
  })

  it('computes second quincena progress from the actual month length', () => {
    const febSecond = demoPayroll('2026-02-20')
    expect(febSecond.current).toMatchObject({
      mes: 2,
      anio: 2026,
      quincena: 2,
      day: 5,
      totalDays: 13,
    })
    expect(febSecond.others).toEqual([
      { id: -2, mes: 1, anio: 2026, quincena: 2, atrasado: true },
      { id: -3, mes: 1, anio: 2026, quincena: 1, atrasado: true },
    ])

    expect(demoPayroll('2026-10-15').current).toMatchObject({
      quincena: 1,
      day: 15,
      totalDays: 15,
    })
    expect(demoPayroll('2026-10-31').current).toMatchObject({
      quincena: 2,
      day: 16,
      totalDays: 16,
    })
  })
})

describe('demoMyWeek', () => {
  it('builds a Monday-to-Sunday schedule with a half-day Saturday and Sunday off', () => {
    const week = demoMyWeek('2026-10-07')

    expect(week.days.map((day) => day.date)).toEqual([
      '2026-10-05',
      '2026-10-06',
      '2026-10-07',
      '2026-10-08',
      '2026-10-09',
      '2026-10-10',
      '2026-10-11',
    ])

    for (const weekday of week.days.slice(0, 5)) {
      expect(weekday).toMatchObject({
        isDayOff: false,
        startTime: '08:00',
        endTime: '17:00',
        hours: 8,
        scheduleName: 'Turno de mañana',
        branchName: 'San José',
      })
    }

    expect(week.days[5]).toMatchObject({
      isDayOff: false,
      startTime: '08:00',
      endTime: '12:00',
      hours: 4,
      scheduleName: 'Turno de mañana',
      branchName: 'San José',
    })

    expect(week.days[6]).toMatchObject({
      isDayOff: true,
      scheduleId: null,
      scheduleName: null,
      startTime: null,
      endTime: null,
      hours: 0,
      branchName: null,
    })

    const summedHours = week.days.reduce((sum, day) => sum + day.hours, 0)
    expect(week.weeklyTotal).toBe(44)
    expect(week.weeklyTotal).toBe(summedHours)
  })
})

describe('demoEvaluations', () => {
  it('uses the year from todayIso and keeps evaluated plus pending equal to the demo roster', () => {
    const summary = demoEvaluations('2026-10-07')

    expect(summary.year).toBe(2026)
    expect(summary.evaluated + summary.pending).toBe(48)
    expect(summary.average).toBeGreaterThanOrEqual(1)
    expect(summary.average).toBeLessThanOrEqual(10)
    expect(summary.recent.length).toBeGreaterThan(0)
    expect(summary.recent.every((item) => item.id < 0)).toBe(true)
    expect(summary.pendingNames.length).toBeGreaterThan(0)
  })
})

describe('demoMyAbsences', () => {
  it('returns one pending request, one upcoming approved leave and one past sick leave', () => {
    const summary = demoMyAbsences('2026-10-07')

    expect(summary.pending).toBe(1)
    expect(summary.absences).toHaveLength(3)
    expect(summary.absences.map((item) => [item.startsIn, item.estado])).toEqual([
      [12, 'aprobada'],
      [30, 'pendiente'],
      [-9, 'aprobada'],
    ])
    expect(summary.absences.every((item) => item.isNow === false)).toBe(true)
  })
})

describe('demoWeekSchedule', () => {
  it.each([
    ['2026-10-07', 2],
    ['2026-10-11', 6],
  ])(
    'marks today (%s) within a Monday-to-Sunday week and balances working, off and unassigned counts',
    (todayIso, expectedTodayIndex) => {
      const schedule = demoWeekSchedule(todayIso)

      expect(schedule.days.map((day) => day.date)).toEqual([
        '2026-10-05',
        '2026-10-06',
        '2026-10-07',
        '2026-10-08',
        '2026-10-09',
        '2026-10-10',
        '2026-10-11',
      ])
      expect(schedule.days.map((day) => day.label)).toEqual([
        'LU',
        'MA',
        'MI',
        'JU',
        'VI',
        'SÁ',
        'DO',
      ])
      expect(schedule.days.filter((day) => day.isToday)).toHaveLength(1)
      expect(schedule.days[expectedTodayIndex].isToday).toBe(true)

      expect(schedule.rosterSize).toBe(48)
      expect(schedule.unassigned).toBe(3)
      expect(schedule.unassignedNames).toHaveLength(schedule.unassigned)

      for (const day of schedule.days) {
        expect(day.working + day.off + schedule.unassigned).toBe(schedule.rosterSize)
      }
    }
  )
})

describe('static demo fixtures', () => {
  it('keeps DEMO_TEAM and DEMO_ATTENDANCE counts internally consistent', () => {
    const teamTotal = DEMO_TEAM.reduce((sum, branch) => sum + branch.count, 0)
    expect(teamTotal).toBe(48)
    expect(DEMO_TEAM.every((branch) => branch.count > 0)).toBe(true)

    const {
      expected,
      onTime,
      late,
      pending,
      missing,
      justified,
      working,
      left,
      latePeople,
      missingPeople,
      pendingPeople,
    } = DEMO_ATTENDANCE

    expect(onTime + late + pending + missing + justified).toBe(expected)
    expect(working + left).toBe(onTime + late)
    expect(latePeople).toHaveLength(late)
    expect(missingPeople).toHaveLength(missing)
    expect(pendingPeople).toHaveLength(pending)
  })

  it('keeps DEMO_RECRUITMENT, DEMO_MONTH, DEMO_ABSENCES, DEMO_CONTRACTS, DEMO_SETTLEMENTS and DEMO_MY_DAY coherent', () => {
    const phasesTotal = DEMO_RECRUITMENT.phases.reduce((sum, phase) => sum + phase.count, 0)
    expect(phasesTotal).toBe(DEMO_RECRUITMENT.total)
    expect(DEMO_RECRUITMENT.newest.every((candidate) => candidate.id < 0)).toBe(true)

    const peopleTardias = DEMO_MONTH.people.reduce((sum, person) => sum + person.tardias, 0)
    const peopleAusencias = DEMO_MONTH.people.reduce((sum, person) => sum + person.ausencias, 0)
    expect(peopleTardias).toBeLessThanOrEqual(DEMO_MONTH.tardias)
    expect(peopleAusencias).toBeLessThanOrEqual(DEMO_MONTH.ausencias)

    const fullDayOutToday = DEMO_ABSENCES.absences.filter(
      (absence) => absence.coversToday && !absence.esIntradia
    ).length
    expect(DEMO_ABSENCES.outToday).toBe(fullDayOutToday)

    expect(DEMO_CONTRACTS.map((contract) => contract.daysLeft)).toEqual(
      [...DEMO_CONTRACTS].map((contract) => contract.daysLeft).sort((a, b) => a - b)
    )
    expect(DEMO_CONTRACTS.some((contract) => contract.daysLeft < 0)).toBe(true)
    expect(DEMO_CONTRACTS.some((contract) => contract.daysLeft > 0)).toBe(true)
    expect(DEMO_CONTRACTS.every((contract) => contract.labId < 0 && contract.employeeId < 0)).toBe(
      true
    )

    expect(DEMO_SETTLEMENTS.length).toBeGreaterThan(0)
    expect(
      DEMO_SETTLEMENTS.every(
        (settlement) => settlement.id < 0 && /^\d{4}-\d{2}-\d{2}$/.test(settlement.fechaSalida)
      )
    ).toBe(true)

    expect(DEMO_MY_DAY.status).toBe('lunch')
    expect(DEMO_MY_DAY.steps).toHaveLength(6)
    expect(DEMO_MY_DAY.steps.slice(0, 4).every((step) => step.time !== null)).toBe(true)
    expect(DEMO_MY_DAY.steps.slice(4).every((step) => step.time === null)).toBe(true)
  })
})
