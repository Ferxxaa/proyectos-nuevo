import { Component, NgZone, OnInit } from '@angular/core';
import { firestoreDB } from '../../firebase-init';
import { FasePrograma, GrupoCalidad } from './programa-calidad.component';

/**
 * Consolidado del Programa de Calidad: lee todos los programas de 'programaCalidad'
 * (un documento por subproyecto y mes) y muestra el cumplimiento de todas las obras.
 * Solo lectura: lo que se edita sigue estando en la pestaña Programa Calidad de cada obra.
 */
const COLECCION_PROGRAMA = 'programaCalidad';

const MESES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
  'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const MESES_CORTO = ['Ene', 'Feb', 'Mar', 'Abr', 'May', 'Jun', 'Jul', 'Ago', 'Sep', 'Oct', 'Nov', 'Dic'];

const COLOR_CUMPLIDA = '#2f9e5b';
const COLOR_NR = '#d64545';
const COLOR_ATRASADA = '#e07b24';
const COLOR_PENDIENTE = '#cfd8e1';

export interface ConteoCalidad {
  programadas: number;
  cumplidas: number;
  noRealizadas: number;
  hastaHoy: number;
  atrasadas: number;   // programadas que ya pasaron y siguen sin marcar (solo programas validados)
}

interface GestionConsolidada {
  titulo: string;
  conteo: ConteoCalidad;
  pct: number;
  clase: string;
}

interface ProgramaConsolidado {
  idSubProyecto: string;
  nombre: string;
  mes: string;          // 'YYYY-MM'
  anio: number;
  numMes: number;       // 1..12
  estado: FasePrograma;
  programadoPor: string;
  fechaProgramado: string;
  validadoPor: string;
  fechaValidado: string;
  conteo: ConteoCalidad;
  gestiones: GestionConsolidada[];
}

interface ParteColumna { pct: number; color: string; }

interface ColumnaMes {
  mes: number;
  corto: string;
  nombre: string;
  alto: number;
  texto: string;
  titulo: string;
  partes: ParteColumna[];
}

interface CeldaMatriz {
  mes: number;
  hay: boolean;
  sinDias: boolean;     // hay programa, pero todavía no tiene días marcados
  texto: string;
  clase: string;
  estado: FasePrograma;
  titulo: string;
}

interface FilaMatriz {
  id: string;
  nombre: string;
  celdas: CeldaMatriz[];
  conteo: ConteoCalidad;
  pct: number;
  clase: string;
}

interface FilaMes {
  id: string;
  nombre: string;
  programa: ProgramaConsolidado;
  pct: number;
  pctProgramado: number;
  clase: string;
}

@Component({
  selector: 'app-consolidado-calidad',
  templateUrl: './consolidado-calidad.component.html',
  styleUrls: ['./consolidado-calidad.component.css']
})
export class ConsolidadoCalidadComponent implements OnInit {
  readonly mesesLista = MESES.map((nombre, i) => ({ numero: i + 1, nombre: nombre, corto: MESES_CORTO[i] }));
  readonly colores = { cumplida: COLOR_CUMPLIDA, nr: COLOR_NR, atrasada: COLOR_ATRASADA, pendiente: COLOR_PENDIENTE };

  cargando = false;
  errorCarga = false;

  private programas: ProgramaConsolidado[] = [];

  // Filtros
  vista: 'anio' | 'mes' = 'anio';
  anio: number = new Date().getFullYear();
  mes: number = new Date().getMonth() + 1;
  obra: string = 'todos';
  soloValidados = false;

  anios: number[] = [];
  obras: { id: string, nombre: string }[] = [];

  // Resultados
  kpi = {
    obras: 0, programas: 0, programadas: 0, cumplidas: 0, noRealizadas: 0, atrasadas: 0,
    pctReal: null as number, pctProgramado: null as number, claseReal: 'pct-na',
    borrador: 0, pendiente: 0, validado: 0
  };
  /** Ancho (%) de cada estado en la barrita de la tarjeta "Programas". */
  barraEstados = { borrador: 0, pendiente: 0, validado: 0 };
  mesesConDato: { [mes: number]: boolean } = {};
  graficoMeses: ColumnaMes[] = [];
  hayGrafico = false;
  matriz: FilaMatriz[] = [];
  matrizTotales: CeldaMatriz[] = [];
  matrizTotal = { texto: '-', clase: 'pct-na', programadas: 0, cumplidas: 0 };
  filasMes: FilaMes[] = [];
  sinProgramaMes: string[] = [];
  porGestion: GestionConsolidada[] = [];
  porValidar: { nombre: string, mes: string, programadoPor: string }[] = [];
  filaAbierta: string = null;

  constructor(private zone: NgZone) { }

  ngOnInit(): void {
    this.cargar();
  }

  // ===== Carga =====

  cargar(): void {
    this.cargando = true;
    this.errorCarga = false;
    let consulta: Promise<any>;
    try {
      consulta = firestoreDB.collection(COLECCION_PROGRAMA).get();
    } catch (err) {
      console.error('[consolidado-calidad] No se pudo conectar a Firestore', err);
      this.cargando = false;
      this.errorCarga = true;
      return;
    }
    consulta
      .then((snap: any) => this.zone.run(() => {
        const lista: ProgramaConsolidado[] = [];
        snap.forEach((doc: any) => {
          const p = this.convertir(doc.data());
          if (p) { lista.push(p); }
        });
        this.programas = lista;
        this.unificarNombres();
        this.armarAnios();
        this.cargando = false;
        this.recalcular();
      }))
      .catch((err: any) => this.zone.run(() => {
        console.error('[consolidado-calidad] Error al cargar', err);
        this.cargando = false;
        this.errorCarga = true;
      }));
  }

  private convertir(d: any): ProgramaConsolidado {
    if (!d || d.idSubProyecto === undefined || d.idSubProyecto === null || !d.mes) { return null; }
    const partes = String(d.mes).split('-');
    const anio = Number(partes[0]);
    const numMes = Number(partes[1]);
    if (!anio || !numMes || numMes < 1 || numMes > 12) { return null; }

    const estado: FasePrograma = d.estado || 'borrador';
    const grupos: GrupoCalidad[] = d.grupos || [];
    const gestiones: GestionConsolidada[] = grupos.map(g => {
      const conteo = this.contar(g.actividades || [], anio, numMes, estado);
      const pct = this.pctDe(conteo);
      return { titulo: (g.titulo || 'Sin nombre').trim(), conteo: conteo, pct: pct, clase: this.claseSemaforo(pct) };
    });

    return {
      idSubProyecto: String(d.idSubProyecto),
      nombre: (d.nombreSubProyecto || d.obra || '').trim(),
      mes: d.mes,
      anio: anio,
      numMes: numMes,
      estado: estado,
      programadoPor: d.programadoPor || '',
      fechaProgramado: d.fechaProgramado || '',
      validadoPor: d.validadoPor || '',
      fechaValidado: d.fechaValidado || '',
      conteo: this.sumar(gestiones.map(g => g.conteo)),
      gestiones: gestiones
    };
  }

  /** Mismo criterio del Programa de Calidad: P, 1 y NR cuentan como programadas. */
  private contar(actividades: any[], anio: number, numMes: number, estado: FasePrograma): ConteoCalidad {
    const c = this.conteoVacio();
    const totalDias = new Date(anio, numMes, 0).getDate();
    const ahora = new Date();
    const claveP = anio * 12 + numMes;
    const claveHoy = ahora.getFullYear() * 12 + ahora.getMonth() + 1;
    const limite = claveP < claveHoy ? 31 : (claveP > claveHoy ? 0 : ahora.getDate());
    const limiteAtraso = claveP < claveHoy ? 31 : (claveP > claveHoy ? 0 : ahora.getDate() - 1);

    actividades.forEach(a => {
      const dias = (a && a.dias) || {};
      Object.keys(dias).forEach(k => {
        const dia = Number(k);
        if (!dia || dia > totalDias) { return; }
        const v = dias[k];
        if (v === 'P' || v === '1' || v === 'NR') {
          c.programadas++;
          if (dia <= limite) { c.hastaHoy++; }
        }
        if (v === '1') { c.cumplidas++; }
        if (v === 'NR') { c.noRealizadas++; }
        if (v === 'P' && estado === 'validado' && dia <= limiteAtraso) { c.atrasadas++; }
      });
    });
    return c;
  }

  /** Un mismo subproyecto usa el último nombre no vacío que tenga. */
  private unificarNombres(): void {
    const nombres: { [id: string]: string } = {};
    this.programas.slice().sort((a, b) => a.mes.localeCompare(b.mes)).forEach(p => {
      if (p.nombre) { nombres[p.idSubProyecto] = p.nombre; }
    });
    this.programas.forEach(p => p.nombre = nombres[p.idSubProyecto] || ('Subproyecto ' + p.idSubProyecto));
  }

  private armarAnios(): void {
    const anios: { [a: number]: boolean } = {};
    anios[new Date().getFullYear()] = true;
    this.programas.forEach(p => anios[p.anio] = true);
    this.anios = Object.keys(anios).map(Number).sort((a, b) => a - b);
    if (this.anios.indexOf(this.anio) < 0) { this.anio = this.anios[this.anios.length - 1]; }
  }

  // ===== Filtros =====

  cambiarVista(vista: 'anio' | 'mes'): void {
    this.vista = vista;
    this.filaAbierta = null;
    this.recalcular();
  }

  verMes(mes: number): void {
    this.mes = mes;
    this.vista = 'mes';
    this.filaAbierta = null;
    this.recalcular();
  }

  moverMes(delta: number): void {
    const nuevo = this.mes + delta;
    if (nuevo < 1 || nuevo > 12) { return; }
    this.verMes(nuevo);
  }

  quitarFiltroObra(): void {
    this.obra = 'todos';
    this.recalcular();
  }

  toggleFila(id: string): void {
    this.filaAbierta = this.filaAbierta === id ? null : id;
  }

  get nombreMesActual(): string {
    return MESES[this.mes - 1] + ' ' + this.anio;
  }

  get nombreObraFiltro(): string {
    if (this.obra === 'todos') { return 'Todas las obras'; }
    return (this.obras.filter(o => o.id === this.obra)[0] || { nombre: 'Obra' }).nombre;
  }

  esMesActual(mes: number): boolean {
    const hoy = new Date();
    return this.anio === hoy.getFullYear() && mes === hoy.getMonth() + 1;
  }

  // ===== Cálculo =====

  recalcular(): void {
    const delAnio = this.programas.filter(p => p.anio === this.anio);

    // Obras del año (sin depender de "solo validados", para que el selector no salte)
    const obras: { [id: string]: string } = {};
    delAnio.forEach(p => obras[p.idSubProyecto] = p.nombre);
    this.obras = Object.keys(obras)
      .map(id => ({ id: id, nombre: obras[id] }))
      .sort((a, b) => a.nombre.localeCompare(b.nombre));
    if (this.obra !== 'todos' && !obras[this.obra]) { this.obra = 'todos'; }

    const deObra = delAnio.filter(p => this.obra === 'todos' || p.idSubProyecto === this.obra);
    const filtrados = deObra.filter(p => !this.soloValidados || p.estado === 'validado');
    const alcance = this.vista === 'mes' ? filtrados.filter(p => p.numMes === this.mes) : filtrados;

    this.mesesConDato = {};
    filtrados.forEach(p => this.mesesConDato[p.numMes] = true);

    this.porValidar = deObra
      .filter(p => p.estado === 'pendiente' && (this.vista === 'anio' || p.numMes === this.mes))
      .sort((a, b) => a.mes.localeCompare(b.mes) || a.nombre.localeCompare(b.nombre))
      .map(p => ({ nombre: p.nombre, mes: MESES[p.numMes - 1], programadoPor: p.programadoPor }));

    this.armarKpi(alcance);
    this.armarGrafico(filtrados);
    this.armarMatriz(filtrados);
    this.armarMes(filtrados, deObra);
    this.armarPorGestion(alcance);
  }

  private armarKpi(alcance: ProgramaConsolidado[]): void {
    const c = this.sumar(alcance.map(p => p.conteo));
    const ids: { [id: string]: boolean } = {};
    alcance.forEach(p => ids[p.idSubProyecto] = true);
    const pctReal = this.pctDe(c);
    this.kpi = {
      obras: Object.keys(ids).length,
      programas: alcance.length,
      programadas: c.programadas,
      cumplidas: c.cumplidas,
      noRealizadas: c.noRealizadas,
      atrasadas: c.atrasadas,
      pctReal: pctReal,
      pctProgramado: c.programadas ? Math.round(c.hastaHoy * 100 / c.programadas) : null,
      claseReal: this.claseSemaforo(pctReal),
      borrador: alcance.filter(p => p.estado === 'borrador').length,
      pendiente: alcance.filter(p => p.estado === 'pendiente').length,
      validado: alcance.filter(p => p.estado === 'validado').length
    };
    const n = alcance.length || 1;
    this.barraEstados = {
      borrador: this.kpi.borrador * 100 / n,
      pendiente: this.kpi.pendiente * 100 / n,
      validado: this.kpi.validado * 100 / n
    };
  }

  private armarGrafico(filtrados: ProgramaConsolidado[]): void {
    const porMes = this.mesesLista.map(m => this.sumar(filtrados.filter(p => p.numMes === m.numero).map(p => p.conteo)));
    const maximo = Math.max.apply(null, porMes.map(c => c.programadas).concat([0]));
    this.hayGrafico = maximo > 0;
    this.graficoMeses = this.mesesLista.map((m, i) => {
      const c = porMes[i];
      const pct = this.pctDe(c);
      const pendientes = Math.max(0, c.programadas - c.cumplidas - c.noRealizadas - c.atrasadas);
      const parte = (n: number) => c.programadas ? n * 100 / c.programadas : 0;
      return {
        mes: m.numero,
        corto: m.corto,
        nombre: m.nombre,
        alto: maximo ? c.programadas * 100 / maximo : 0,
        texto: pct === null ? '' : pct + '%',
        titulo: c.programadas
          ? `${m.nombre}: ${c.cumplidas} cumplidas, ${c.noRealizadas} no realizadas, ${c.atrasadas} atrasadas de ${c.programadas} programadas · clic para ver el mes`
          : `${m.nombre}: sin actividades programadas`,
        partes: [
          { pct: parte(pendientes), color: COLOR_PENDIENTE },
          { pct: parte(c.atrasadas), color: COLOR_ATRASADA },
          { pct: parte(c.noRealizadas), color: COLOR_NR },
          { pct: parte(c.cumplidas), color: COLOR_CUMPLIDA }
        ]
      };
    });
  }

  private armarMatriz(filtrados: ProgramaConsolidado[]): void {
    const ids: { [id: string]: string } = {};
    filtrados.forEach(p => ids[p.idSubProyecto] = p.nombre);

    this.matriz = Object.keys(ids)
      .map(id => {
        const propios = filtrados.filter(p => p.idSubProyecto === id);
        const conteo = this.sumar(propios.map(p => p.conteo));
        const pct = this.pctDe(conteo);
        return {
          id: id,
          nombre: ids[id],
          celdas: this.mesesLista.map(m => this.celda(propios.filter(p => p.numMes === m.numero)[0], m.numero)),
          conteo: conteo,
          pct: pct,
          clase: this.claseSemaforo(pct)
        };
      })
      .sort((a, b) => a.nombre.localeCompare(b.nombre));

    this.matrizTotales = this.mesesLista.map(m => {
      const c = this.sumar(filtrados.filter(p => p.numMes === m.numero).map(p => p.conteo));
      const pct = this.pctDe(c);
      return {
        mes: m.numero,
        hay: c.programadas > 0,
        sinDias: false,
        texto: pct === null ? '' : pct + '%',
        clase: this.claseSemaforo(pct),
        estado: null,
        titulo: `${m.nombre}: ${c.cumplidas} de ${c.programadas}`
      };
    });

    const total = this.sumar(filtrados.map(p => p.conteo));
    const pctTotal = this.pctDe(total);
    this.matrizTotal = {
      texto: pctTotal === null ? '-' : pctTotal + '%',
      clase: this.claseSemaforo(pctTotal),
      programadas: total.programadas,
      cumplidas: total.cumplidas
    };
  }

  private celda(p: ProgramaConsolidado, mes: number): CeldaMatriz {
    if (!p) {
      return { mes: mes, hay: false, sinDias: false, texto: '', clase: 'celda-vacia', estado: null, titulo: MESES[mes - 1] + ': sin programa' };
    }
    const pct = this.pctDe(p.conteo);
    if (!p.conteo.programadas) {
      return {
        mes: mes, hay: true, sinDias: true, texto: 'Sin días', clase: 'pct-na', estado: p.estado,
        titulo: `${MESES[mes - 1]} · ${this.textoFase(p.estado)} · programa creado, todavía sin días marcados · clic para ver el mes`
      };
    }
    return {
      mes: mes,
      hay: true,
      sinDias: false,
      texto: pct + '%',
      clase: this.claseSemaforo(pct),
      estado: p.estado,
      titulo: `${MESES[mes - 1]} · ${this.textoFase(p.estado)} · ${p.conteo.cumplidas} de ${p.conteo.programadas} cumplidas`
        + (p.conteo.atrasadas ? ` · ${p.conteo.atrasadas} atrasadas` : '') + ' · clic para ver el mes'
    };
  }

  private armarMes(filtrados: ProgramaConsolidado[], deObra: ProgramaConsolidado[]): void {
    const delMes = filtrados.filter(p => p.numMes === this.mes);
    this.filasMes = delMes
      .map(p => {
        const pct = this.pctDe(p.conteo);
        return {
          id: p.idSubProyecto,
          nombre: p.nombre,
          programa: p,
          pct: pct,
          pctProgramado: p.conteo.programadas ? Math.round(p.conteo.hastaHoy * 100 / p.conteo.programadas) : null,
          clase: this.claseSemaforo(pct)
        };
      })
      .sort((a, b) => a.nombre.localeCompare(b.nombre));

    // Obras con programa en el año pero no en este mes
    const conPrograma: { [id: string]: boolean } = {};
    delMes.forEach(p => conPrograma[p.idSubProyecto] = true);
    const nombres: { [id: string]: string } = {};
    deObra.forEach(p => { if (!conPrograma[p.idSubProyecto]) { nombres[p.idSubProyecto] = p.nombre; } });
    // si el filtro "solo validados" sacó el programa del mes, se dice
    const sacadosPorFiltro: { [id: string]: boolean } = {};
    deObra.forEach(p => { if (p.numMes === this.mes && !conPrograma[p.idSubProyecto]) { sacadosPorFiltro[p.idSubProyecto] = true; } });
    this.sinProgramaMes = Object.keys(nombres)
      .map(id => nombres[id] + (sacadosPorFiltro[id] ? ' (sin validar)' : ''))
      .sort((a, b) => a.localeCompare(b));
  }

  private armarPorGestion(alcance: ProgramaConsolidado[]): void {
    const grupos: { [clave: string]: GestionConsolidada } = {};
    const orden: string[] = [];
    alcance.forEach(p => p.gestiones.forEach(g => {
      const clave = g.titulo.toUpperCase();
      if (!grupos[clave]) {
        grupos[clave] = { titulo: g.titulo, conteo: this.conteoVacio(), pct: null, clase: 'pct-na' };
        orden.push(clave);
      }
      grupos[clave].conteo = this.sumar([grupos[clave].conteo, g.conteo]);
    }));
    this.porGestion = orden
      .map(clave => {
        const g = grupos[clave];
        g.pct = this.pctDe(g.conteo);
        g.clase = this.claseSemaforo(g.pct);
        return g;
      })
      .filter(g => g.conteo.programadas > 0)
      .sort((a, b) => b.conteo.programadas - a.conteo.programadas);
  }

  // ===== Utilidades =====

  private conteoVacio(): ConteoCalidad {
    return { programadas: 0, cumplidas: 0, noRealizadas: 0, hastaHoy: 0, atrasadas: 0 };
  }

  private sumar(lista: ConteoCalidad[]): ConteoCalidad {
    return lista.reduce((t, c) => ({
      programadas: t.programadas + c.programadas,
      cumplidas: t.cumplidas + c.cumplidas,
      noRealizadas: t.noRealizadas + c.noRealizadas,
      hastaHoy: t.hastaHoy + c.hastaHoy,
      atrasadas: t.atrasadas + c.atrasadas
    }), this.conteoVacio());
  }

  private pctDe(c: ConteoCalidad): number {
    return c && c.programadas ? Math.round(c.cumplidas * 100 / c.programadas) : null;
  }

  pctTexto(valor: number, base: number): string {
    return base ? Math.round(valor * 100 / base) + '%' : '-';
  }

  /** Mismo semáforo del Programa de Calidad. */
  claseSemaforo(pct: number): string {
    if (pct === null || pct === undefined) { return 'pct-na'; }
    if (pct >= 90) { return 'pct-ok'; }
    if (pct >= 75) { return 'pct-medio'; }
    return 'pct-bajo';
  }

  textoFase(fase: FasePrograma): string {
    switch (fase) {
      case 'pendiente': return 'Por validar';
      case 'validado': return 'Validado';
      default: return 'En programación';
    }
  }

  iconoFase(fase: FasePrograma): string {
    switch (fase) {
      case 'pendiente': return 'fa-clock-o';
      case 'validado': return 'fa-check-circle';
      default: return 'fa-pencil';
    }
  }

  trackId(_: number, item: { id: string }): string {
    return item.id;
  }
}