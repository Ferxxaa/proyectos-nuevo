import { Component, EventEmitter, HostListener, Input, NgZone, OnChanges, OnDestroy, Output, SimpleChanges } from '@angular/core';
import { firestoreDB } from '../../firebase-init';
import { getFeriadosChile } from '../estadisticas-hh/control-asistencia.component';
// Misma subida a Firebase Storage que usa el Programa SSO/MA
import { AdjuntoRegistro, TAMANO_MAXIMO_ADJUNTO, subirAdjunto, borrarAdjunto } from '../programa-sso/programa-registro';

const COLECCION_PROGRAMA = 'programaCalidad';

/** '' = vacío · 'P' = programada · '1' = cumplida · 'NR' = no realizada · 'NA' = no aplica */
export type EstadoDia = '' | 'P' | '1' | 'NR' | 'NA';

/** Flujo (igual que Programa SSO/MA): borrador → pendiente de validación → validado */
export type FasePrograma = 'borrador' | 'pendiente' | 'validado';

export type EstadoGuardado = '' | 'pendiente' | 'guardando' | 'guardado' | 'error';

/** Registro de un día (igual que el Programa SSO): respaldos, observación y quién lo hizo. El cumplimiento va en "dias". */
export interface RegistroCalidad {
  observacion: string;
  adjuntos: AdjuntoRegistro[];
  registradoPor: string;
  fechaRegistro: string;
}

export interface ActividadCalidad {
  nombre: string;
  frecuencia: string;
  dias: { [dia: number]: EstadoDia };
  registros?: { [dia: number]: RegistroCalidad };
  adjuntos?: AdjuntoRegistro[];   // versión anterior (por actividad): solo se conserva
}

export interface GrupoCalidad {
  titulo: string;
  actividades: ActividadCalidad[];
}

export interface HistorialPrograma {
  accion: string;
  usuario: string;
  fecha: string;
  comentario: string;
}

export interface ProgramaCalidad {
  mes: string;            // 'YYYY-MM'
  obra: string;
  codigo: string;
  version: string;
  elaboradoPor: string;
  feriados: number[];
  feriadosChile?: boolean; // true = ya se cargaron los feriados de Chile del mes
  grupos: GrupoCalidad[];
  estado: FasePrograma;
  programadoPor: string;
  fechaProgramado: string;
  validadoPor: string;
  fechaValidado: string;
  historial: HistorialPrograma[];
}

export interface DiaMes {
  numero: number;
  letra: string;
  finDeSemana: boolean;
  hoy: boolean;
}

export interface ResumenCalidad {
  programadas: number;
  cumplidas: number;
  noRealizadas: number;
}

interface HerramientaDia {
  valor: EstadoDia;
  etiqueta: string;
  texto: string;
  clase: string;
  icono: string;
}

interface Confirmacion {
  titulo: string;
  mensaje: string;
  textoBoton: string;
  tipo: string;            // 'primario' | 'exito' | 'peligro'
  pedirComentario: boolean;
  accion: (comentario: string) => void;
}

/** Popup de registro de un día. */
interface ModalRegistro {
  programa: ProgramaCalidad;
  actividad: ActividadCalidad;
  dia: number;
  codigo: string;
  fechaTexto: string;
  soloLectura: boolean;
  existente: boolean;
  valor: EstadoDia;          // '1' cumplida · 'NR' no realizada · 'P' sin marcar
  observacion: string;
  adjuntos: AdjuntoRegistro[];
  registradoPor: string;
  fechaRegistro: string;
}

@Component({
  selector: 'app-programa-calidad',
  templateUrl: './programa-calidad.component.html',
  styleUrls: ['./programa-calidad.component.css']
})
export class ProgramaCalidadComponent implements OnChanges, OnDestroy {
  // Mismos inputs que app-programa-sso
  @Input() idSubProyecto: any;
  @Input() nombreSubProyecto: string = '';
  @Input() editable: boolean = true;       // false = cliente / solo lectura
  @Input() puedeValidar: boolean = false;  // Director de Proyecto o Sub-gerente
  /** Opcional: avisa al padre cada vez que cambia algo (el guardado en Firestore lo hace el componente). */
  @Output() programasChange = new EventEmitter<ProgramaCalidad[]>();

  titulo = 'Programa de Calidad';

  programas: ProgramaCalidad[] = [];
  programaActual: ProgramaCalidad = null;
  /** Año y mes seleccionados en las pestañas ('YYYY-MM'). */
  anio: number = new Date().getFullYear();
  mesSeleccionado: string = '';
  dias: DiaMes[] = [];
  herramienta: EstadoDia = 'P';

  cargando = false;
  estadoGuardado: EstadoGuardado = '';
  mensajeError = '';
  erroresProgramacion: string[] = [];
  confirmacion: Confirmacion = null;
  comentarioConfirmacion = '';
  verHistorial = false;

  // Popup de registro
  modal: ModalRegistro = null;
  errorModal = '';
  subiendo = 0;
  textoSubida = '';
  guardandoRegistro = false;
  private adjNuevos: AdjuntoRegistro[] = [];     // subidos en este popup (se borran si se cancela)
  private adjQuitados: AdjuntoRegistro[] = [];   // existentes que se quitan al guardar
  readonly niveles = [
    { valor: '1', pct: '100%', etiqueta: 'Cumplida' },
    { valor: 'NR', pct: '0%', etiqueta: 'No realizada' }
  ];

  private readonly herrProgramacion: HerramientaDia[] = [
    { valor: 'P', etiqueta: 'Programada', texto: '', clase: 'm-azul', icono: '' },
    { valor: 'NA', etiqueta: 'No aplica', texto: 'NA', clase: 'm-na', icono: '' },
    { valor: '', etiqueta: 'Borrar', texto: '', clase: 'dia-borrar', icono: 'fa-eraser' }
  ];

  readonly frecuencias: string[] = [
    'DIARIO', 'SEMANAL', 'MENSUAL', 'SEGÚN NECESIDADES', 'ENTREGA SECTOR', 'SEGÚN EETT', 'POR TURNO'
  ];

  /** Opciones del selector; si la actividad trae una frecuencia antigua que no está en la lista, se agrega para no perderla. */
  opcionesFrecuencia(actividad: ActividadCalidad): string[] {
    const actual = actividad && actividad.frecuencia ? actividad.frecuencia : '';
    return actual && this.frecuencias.indexOf(actual) < 0 ? this.frecuencias.concat([actual]) : this.frecuencias;
  }

  private readonly letras = ['D', 'L', 'M', 'M', 'J', 'V', 'S'];
  readonly meses = [
    'Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio',
    'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'
  ];

  private readonly nombresDia = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado'];

  pintando = false;
  private valorArrastre: EstadoDia = '';
  private timerGuardado: any = null;
  private programaPorGuardar: ProgramaCalidad = null;

  private usuarioActual = '';

  constructor(private zone: NgZone) {
    // Mismo origen del nombre que usa Programa SSO/MA
    try {
      const u = JSON.parse(localStorage.getItem('usuario') || '{}');
      this.usuarioActual = u.nombreUsuario || u.nombre || u.usuario || '';
    } catch (e) {
      this.usuarioActual = '';
    }
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (changes.idSubProyecto) {
      this.guardarPendiente();
      this.cargar();
    }
  }

  ngOnDestroy(): void {
    this.descartarRegistro();
    this.guardarPendiente();
  }

  // ===== Permisos =====

  /** Cliente / sin permiso de edición: solo mira. */
  get soloLectura(): boolean {
    return !this.editable;
  }

  /** Gestiones, actividades, frecuencias y feriados solo se tocan en la fase de programación. */
  get puedeEditarEstructura(): boolean {
    return !this.soloLectura && !!this.programaActual && this.programaActual.estado === 'borrador';
  }

  get herramientas(): HerramientaDia[] {
    if (!this.programaActual || this.soloLectura) { return []; }
    return this.programaActual.estado === 'borrador' ? this.herrProgramacion : [];
  }

  /** En programación se marca cualquier día; ya validado, solo los días programados. */
  puedeMarcar(valor: EstadoDia): boolean {
    if (this.soloLectura || !this.programaActual) { return false; }
    const fase = this.programaActual.estado;
    if (fase === 'borrador') { return true; }
    if (fase === 'validado') { return valor === 'P' || valor === '1' || valor === 'NR'; }
    return false;
  }

  // ===== Firestore =====

  private get tieneId(): boolean {
    return this.idSubProyecto !== null && this.idSubProyecto !== undefined && String(this.idSubProyecto) !== '';
  }

  private mostrarError(contexto: string, err: any): void {
    console.error('[programa-calidad] ' + contexto, err);
    const detalle = err && err.message ? err.message : String(err);
    this.estadoGuardado = 'error';
    this.mensajeError = `${contexto}: ${detalle}`;
  }

  private cargar(): void {
    this.programas = [];
    this.descartarRegistro();
    this.confirmacion = null;
    this.setActual(null);
    this.mesSeleccionado = this.mesHoy();
    this.anio = new Date().getFullYear();
    this.estadoGuardado = '';
    this.mensajeError = '';
    if (!this.tieneId) { return; }

    this.cargando = true;
    const id = String(this.idSubProyecto);
    let consulta: Promise<any>;
    try {
      consulta = firestoreDB.collection(COLECCION_PROGRAMA)
        .where('idSubProyecto', '==', id)
        .get();
    } catch (err) {
      this.cargando = false;
      this.mostrarError('No se pudo conectar a Firestore', err);
      return;
    }
    consulta
      .then((snap: any) => {
        this.zone.run(() => {
          const lista: ProgramaCalidad[] = [];
          snap.forEach((doc: any) => {
            const d: any = doc.data();
            delete d.idSubProyecto;
            delete d.actualizado;
            delete d.nombreSubProyecto;
            lista.push(this.completar(d));
          });
          lista.sort((a, b) => a.mes.localeCompare(b.mes));
          this.programas = lista;
          // Parte en el mes actual (tenga o no programa), como el Programa SSO
          this.irAMes(this.mesHoy());
          this.cargando = false;
        });
      })
      .catch((err: any) => {
        this.zone.run(() => {
          this.cargando = false;
          this.mostrarError('Error al cargar el programa', err);
        });
      });
  }

  /** Rellena campos que no existían en documentos antiguos. */
  private completar(d: any): ProgramaCalidad {
    if (!d.feriados) { d.feriados = []; }
    // Programas creados antes de la carga automática: se suman una vez los feriados de Chile del mes
    if (!d.feriadosChile && d.mes) {
      this.feriadosDelMes(d.mes).forEach((f: number) => { if (d.feriados.indexOf(f) < 0) { d.feriados.push(f); } });
      d.feriados.sort((x: number, y: number) => x - y);
      d.feriadosChile = true;
    }
    if (!d.grupos) { d.grupos = []; }
    if (!d.estado) { d.estado = 'borrador'; }
    if (!d.historial) { d.historial = []; }
    // Evidencia guardada con la versión anterior del popup: pasa al registro del día
    d.grupos.forEach((g: any) => (g.actividades || []).forEach((a: any) => {
      if (!a.dias) { a.dias = {}; }
      Object.keys(a.evidencias || {}).forEach(dia => {
        const lista: any[] = a.evidencias[dia] || [];
        if (!lista.length) { return; }
        if (!a.registros) { a.registros = {}; }
        if (!a.registros[dia]) {
          a.registros[dia] = { observacion: '', adjuntos: lista, registradoPor: lista[0].subidoPor || '', fechaRegistro: lista[0].fecha || '' };
        }
      });
      delete a.evidencias;
    }));
    if (!d.programadoPor) { d.programadoPor = ''; }
    if (!d.fechaProgramado) { d.fechaProgramado = ''; }
    if (!d.validadoPor) { d.validadoPor = ''; }
    if (!d.fechaValidado) { d.fechaValidado = ''; }
    return d as ProgramaCalidad;
  }

  /** Guarda al tiro; devuelve true si quedó en Firestore. */
  guardarAhora(): Promise<boolean> {
    return this.guardarPrograma(this.programaActual);
  }

  private guardarPrograma(programa: ProgramaCalidad): Promise<boolean> {
    if (!programa) { return Promise.resolve(false); }
    if (this.programaPorGuardar && this.programaPorGuardar !== programa) { this.guardarPendiente(); }
    this.programaPorGuardar = programa;
    return this.guardarPendiente();
  }

  private programarGuardado(): void {
    if (!this.programaActual || this.soloLectura) { return; }
    if (this.programaPorGuardar && this.programaPorGuardar !== this.programaActual) {
      this.guardarPendiente();
    }
    this.programaPorGuardar = this.programaActual;
    this.estadoGuardado = 'pendiente';
    clearTimeout(this.timerGuardado);
    this.timerGuardado = setTimeout(() => this.guardarPendiente(), 1200);
  }

  private guardarPendiente(): Promise<boolean> {
    clearTimeout(this.timerGuardado);
    this.timerGuardado = null;
    const programa = this.programaPorGuardar;
    this.programaPorGuardar = null;
    if (!programa) { return Promise.resolve(false); }

    if (!this.tieneId) {
      this.mostrarError('No se guardó', 'el componente no recibió [idSubProyecto]. Copia en <app-programa-calidad> los mismos atributos que tiene <app-programa-sso>.');
      return Promise.resolve(false);
    }

    const id = String(this.idSubProyecto);
    const datos = JSON.parse(JSON.stringify(programa));
    datos.idSubProyecto = id;
    datos.nombreSubProyecto = this.nombreSubProyecto || '';
    datos.actualizado = new Date().toISOString();

    this.estadoGuardado = 'guardando';
    this.mensajeError = '';
    let escritura: Promise<any>;
    try {
      escritura = firestoreDB.collection(COLECCION_PROGRAMA).doc(`${id}_${programa.mes}`).set(datos);
    } catch (err) {
      this.mostrarError('No se pudo conectar a Firestore', err);
      return Promise.resolve(false);
    }
    return escritura
      .then(() => this.zone.run(() => {
        if (this.estadoGuardado === 'guardando') {
          this.estadoGuardado = 'guardado';
          // como en el Programa SSO: el aviso "Guardado" se oculta solo
          setTimeout(() => { if (this.estadoGuardado === 'guardado') { this.estadoGuardado = ''; } }, 2500);
        }
        return true;
      }))
      .catch((err: any) => this.zone.run(() => {
        this.mostrarError('Error al guardar en Firestore', err);
        return false;
      }));
  }

  // ===== Programas / meses =====

  // ----- Pestañas de meses -----

  claveMes(indice: number): string {
    return `${this.anio}-${('0' + (indice + 1)).slice(-2)}`;
  }

  tieneMes(indice: number): boolean {
    const clave = this.claveMes(indice);
    return this.programas.some(p => p.mes === clave);
  }

  esMesSeleccionado(indice: number): boolean {
    return this.mesSeleccionado === this.claveMes(indice);
  }

  esMesActual(indice: number): boolean {
    return this.claveMes(indice) === this.mesHoy();
  }

  seleccionarMesTab(indice: number): void {
    this.irAMes(this.claveMes(indice));
  }

  cambiarAnio(delta: number): void {
    const mesNum = this.mesSeleccionado ? Number(this.mesSeleccionado.split('-')[1]) : new Date().getMonth() + 1;
    this.anio += delta;
    this.irAMes(`${this.anio}-${('0' + mesNum).slice(-2)}`);
  }

  /** Muestra el programa del mes ('YYYY-MM') o el aviso para crearlo. */
  private irAMes(mes: string): void {
    if (!mes) { return; }
    this.guardarPendiente();
    this.mesSeleccionado = mes;
    this.anio = Number(mes.split('-')[0]);
    this.setActual(this.programas.find(p => p.mes === mes) || null);
    this.estadoGuardado = '';
  }

  /** Crea el programa del mes seleccionado copiando las actividades del mes anterior (o la plantilla base). */
  crearProgramaMes(): void {
    const mes = this.mesSeleccionado || this.mesHoy();
    if (this.soloLectura || this.programas.some(p => p.mes === mes)) { return; }
    const programa = this.nuevoPrograma(mes);
    this.programas = [...this.programas, programa].sort((a, b) => a.mes.localeCompare(b.mes));
    this.setActual(programa);
    this.estadoGuardado = '';
    this.notificar();
  }

  private setActual(programa: ProgramaCalidad): void {
    this.programaActual = programa;
    this.dias = programa ? this.calcularDias(programa.mes) : [];
    this.erroresProgramacion = [];
    this.verHistorial = false;
    this.ajustarHerramienta();
  }

  private ajustarHerramienta(): void {
    this.herramienta = 'P';
  }

  /** Copia actividades y datos del último programa (sin marcas); si no hay, usa la plantilla base. */
  private nuevoPrograma(mes: string): ProgramaCalidad {
    // Copia del último programa anterior a ese mes; si no hay, del más cercano
    const previos = this.programas.filter(p => p.mes < mes);
    const anterior = previos.length ? previos[previos.length - 1] : (this.programas.length ? this.programas[0] : null);
    return {
      mes,
      obra: anterior ? anterior.obra : (this.nombreSubProyecto || ''),
      codigo: anterior ? anterior.codigo : 'REG-10.B-08b',
      version: anterior ? anterior.version : '02',
      elaboradoPor: anterior ? anterior.elaboradoPor : 'Área de Calidad',
      feriados: this.feriadosDelMes(mes),
      feriadosChile: true,
      grupos: anterior
        ? anterior.grupos.map(g => ({
            titulo: g.titulo,
            actividades: g.actividades.map(a => ({ nombre: a.nombre, frecuencia: a.frecuencia, dias: {} }))
          }))
        : this.plantillaBase(),
      estado: 'borrador',
      programadoPor: '',
      fechaProgramado: '',
      validadoPor: '',
      fechaValidado: '',
      historial: []
    };
  }

  // ===== Flujo: programar → validar → controlar =====

  solicitarGuardarProgramacion(): void {
    const p = this.programaActual;
    if (!p || p.estado !== 'borrador' || this.soloLectura) { return; }

    this.erroresProgramacion = this.validarProgramacion(p);
    if (this.erroresProgramacion.length) { return; }

    const sinDias = this.actividadesSinDias(p);
    this.abrirConfirmacion({
      titulo: 'Guardar programación',
      mensaje: `La programación de ${this.nombreMes(p.mes)} quedará enviada a validación de un Director de Proyecto o Sub-gerente. `
        + 'Después no se podrá modificar, a menos que la devuelvan o la reabran.'
        + (sinDias ? ` Ojo: hay ${sinDias} actividad(es) sin días marcados.` : ''),
      textoBoton: 'Guardar programación',
      tipo: 'primario',
      pedirComentario: false,
      accion: () => {
        p.estado = 'pendiente';
        p.programadoPor = this.nombreUsuario();
        p.fechaProgramado = new Date().toISOString();
        p.validadoPor = '';
        p.fechaValidado = '';
        this.registrar(p, 'Programación guardada y enviada a validación', '');
        this.ajustarHerramienta();
        this.guardarAhora();
      }
    });
  }

  solicitarValidar(): void {
    const p = this.programaActual;
    if (!p || p.estado !== 'pendiente' || !this.puedeValidar) { return; }
    this.abrirConfirmacion({
      titulo: 'Validar programación',
      mensaje: `Se validará la programación de ${this.nombreMes(p.mes)}. Desde ahora solo se podrá marcar el cumplimiento de los días programados.`,
      textoBoton: 'Validar',
      tipo: 'exito',
      pedirComentario: true,
      accion: comentario => {
        p.estado = 'validado';
        p.validadoPor = this.nombreUsuario();
        p.fechaValidado = new Date().toISOString();
        this.registrar(p, 'Programación validada', comentario);
        this.ajustarHerramienta();
        this.guardarAhora();
      }
    });
  }

  solicitarDevolver(): void {
    const p = this.programaActual;
    if (!p || p.estado !== 'pendiente' || !this.puedeValidar) { return; }
    this.abrirConfirmacion({
      titulo: 'Rechazar programación',
      mensaje: 'La programación vuelve a borrador para que la corrijan y la envíen de nuevo.',
      textoBoton: 'Rechazar',
      tipo: 'peligro',
      pedirComentario: true,
      accion: comentario => {
        p.estado = 'borrador';
        this.registrar(p, 'Programación rechazada', comentario);
        this.ajustarHerramienta();
        this.guardarAhora();
      }
    });
  }

  solicitarReabrir(): void {
    const p = this.programaActual;
    if (!p || p.estado !== 'validado' || !this.puedeValidar) { return; }
    this.abrirConfirmacion({
      titulo: 'Reabrir programación',
      mensaje: 'La programación vuelve a quedar editable y deberá validarse de nuevo. Las marcas de cumplimiento ya hechas se mantienen.',
      textoBoton: 'Reabrir',
      tipo: 'peligro',
      pedirComentario: true,
      accion: comentario => {
        p.estado = 'borrador';
        p.validadoPor = '';
        p.fechaValidado = '';
        this.registrar(p, 'Programación reabierta', comentario);
        this.ajustarHerramienta();
        this.guardarAhora();
      }
    });
  }

  private validarProgramacion(p: ProgramaCalidad): string[] {
    const errores: string[] = [];
    let programados = 0;
    p.grupos.forEach((g, gi) => {
      if (!(g.titulo || '').trim()) { errores.push(`La gestión ${gi + 1} no tiene nombre.`); }
      g.actividades.forEach((a, ai) => {
        if (!(a.nombre || '').trim()) { errores.push(`La actividad ${gi + 1}.${ai + 1} no tiene nombre.`); }
        programados += this.resumenActividad(a).programadas;
      });
    });
    if (!programados) { errores.push('No hay ningún día programado.'); }
    return errores;
  }

  private actividadesSinDias(p: ProgramaCalidad): number {
    let n = 0;
    p.grupos.forEach(g => g.actividades.forEach(a => {
      const tiene = this.dias.some(d => !!a.dias[d.numero]);
      if (!tiene) { n++; }
    }));
    return n;
  }

  private registrar(p: ProgramaCalidad, accion: string, comentario: string): void {
    p.historial.push({ accion, usuario: this.nombreUsuario(), fecha: new Date().toISOString(), comentario: comentario || '' });
  }

  // ===== Popup de confirmación =====

  private abrirConfirmacion(c: Confirmacion): void {
    this.comentarioConfirmacion = '';
    this.confirmacion = c;
  }

  aceptarConfirmacion(): void {
    const c = this.confirmacion;
    const comentario = (this.comentarioConfirmacion || '').trim();
    this.confirmacion = null;
    this.comentarioConfirmacion = '';
    if (c) { c.accion(comentario); }
  }

  cancelarConfirmacion(): void {
    this.confirmacion = null;
    this.comentarioConfirmacion = '';
  }

  // ===== Grupos / actividades =====

  agregarGrupo(): void {
    if (!this.puedeEditarEstructura) { return; }
    this.programaActual.grupos.push({ titulo: 'NUEVA GESTIÓN', actividades: [this.actividadVacia()] });
    this.notificar();
  }

  quitarGrupo(index: number): void {
    if (!this.puedeEditarEstructura) { return; }
    const grupo = this.programaActual.grupos[index];
    const archivos: AdjuntoRegistro[] = [];
    grupo.actividades.forEach(a => this.archivosDe(a).forEach(x => archivos.push(x)));
    const quitar = () => {
      this.programaActual.grupos.splice(index, 1);
      this.notificar();
      this.borrarArchivosTrasGuardar(archivos);
    };
    if (!grupo.actividades.length) { quitar(); return; }
    this.abrirConfirmacion({
      titulo: 'Eliminar gestión',
      mensaje: `Se eliminará "${grupo.titulo}" junto con sus ${grupo.actividades.length} actividades`
        + (archivos.length ? ` y sus ${archivos.length} archivo(s) adjunto(s).` : '.'),
      textoBoton: 'Eliminar',
      tipo: 'peligro',
      pedirComentario: false,
      accion: () => quitar()
    });
  }

  agregarActividad(grupo: GrupoCalidad): void {
    if (!this.puedeEditarEstructura) { return; }
    grupo.actividades.push(this.actividadVacia());
    this.notificar();
  }

  quitarActividad(grupo: GrupoCalidad, index: number): void {
    if (!this.puedeEditarEstructura) { return; }
    const archivos = this.archivosDe(grupo.actividades[index]);
    const quitar = () => {
      grupo.actividades.splice(index, 1);
      this.notificar();
      this.borrarArchivosTrasGuardar(archivos);
    };
    if (!archivos.length) { quitar(); return; }
    this.abrirConfirmacion({
      titulo: 'Eliminar actividad',
      mensaje: `Se eliminará "${grupo.actividades[index].nombre}" junto con sus ${archivos.length} archivo(s) adjunto(s).`,
      textoBoton: 'Eliminar',
      tipo: 'peligro',
      pedirComentario: false,
      accion: () => quitar()
    });
  }

  /** Los archivos se borran de Storage recién cuando el cambio quedó guardado en Firestore. */
  private borrarArchivosTrasGuardar(archivos: AdjuntoRegistro[]): void {
    if (!archivos.length) { return; }
    this.guardarAhora().then(ok => {
      if (ok) { archivos.forEach(x => borrarAdjunto(x)); }
    });
  }

  // ===== Popup de registro (como el Programa SSO) =====

  /** Registrar cumplimiento: solo con el programa validado. */
  get enControl(): boolean {
    return !this.soloLectura && !!this.programaActual && this.programaActual.estado === 'validado';
  }

  private registroDe(actividad: ActividadCalidad, dia: number): RegistroCalidad {
    return (actividad.registros && actividad.registros[dia]) || null;
  }

  adjuntosDia(actividad: ActividadCalidad, dia: number): number {
    const r = this.registroDe(actividad, dia);
    return r && r.adjuntos ? r.adjuntos.length : 0;
  }

  /** Todos los archivos de la actividad en el mes. */
  private archivosDe(actividad: ActividadCalidad): AdjuntoRegistro[] {
    let res: AdjuntoRegistro[] = (actividad.adjuntos || []).slice();
    Object.keys(actividad.registros || {}).forEach(k => {
      const r = this.registroDe(actividad, Number(k));
      if (r) { res = res.concat(r.adjuntos || []); }
    });
    return res;
  }

  private abrirRegistro(actividad: ActividadCalidad, dia: number, codigo: string): void {
    const p = this.programaActual.mes.split('-');
    const fecha = new Date(Number(p[0]), Number(p[1]) - 1, dia);
    const r = this.registroDe(actividad, dia);
    const actual = actividad.dias[dia] || 'P';
    const existente = !!r || actual === '1' || actual === 'NR';
    this.adjNuevos = [];
    this.adjQuitados = [];
    this.errorModal = '';
    this.modal = {
      programa: this.programaActual, actividad, dia, codigo,
      fechaTexto: `${this.nombresDia[fecha.getDay()]} ${dia} de ${this.meses[fecha.getMonth()].toLowerCase()} ${p[0]}`,
      soloLectura: !this.enControl,
      existente,
      valor: existente || !this.enControl ? actual : '1',   // día nuevo: parte en 100%, como el SSO
      observacion: r ? (r.observacion || '') : '',
      adjuntos: r && r.adjuntos ? r.adjuntos.slice() : [],
      registradoPor: r ? (r.registradoPor || '') : '',
      fechaRegistro: r ? (r.fechaRegistro || '') : ''
    };
  }

  /** Clic sobre el que ya está marcado lo quita (por si se marcó por error). */
  elegirCumplimiento(valor: EstadoDia): void {
    if (!this.modal || this.modal.soloLectura) { return; }
    this.modal.valor = this.modal.valor === valor ? 'P' : valor;
  }

  cancelarRegistro(): void {
    if (this.subiendo || this.guardandoRegistro) { return; }
    this.descartarRegistro();
  }

  /** Cierra el popup y borra de Storage lo que se subió y no se guardó. */
  private descartarRegistro(): void {
    this.adjNuevos.forEach(x => borrarAdjunto(x));
    this.cerrarRegistro();
  }

  private cerrarRegistro(): void {
    this.adjNuevos = [];
    this.adjQuitados = [];
    this.modal = null;
    this.errorModal = '';
    this.subiendo = 0;
    this.textoSubida = '';
    this.guardandoRegistro = false;
  }

  clickFondoModal(ev: MouseEvent): void {
    if (ev.target === ev.currentTarget) { this.cancelarRegistro(); }
  }

  @HostListener('document:keydown.escape')
  escape(): void {
    if (this.confirmacion) { this.cancelarConfirmacion(); return; }
    if (this.modal) { this.cancelarRegistro(); }
  }

  guardarRegistro(): void {
    const m = this.modal;
    if (!m || m.soloLectura || this.subiendo || this.guardandoRegistro) { return; }
    const observacion = (m.observacion || '').trim();
    const vacio = m.valor === 'P' && !observacion && !m.adjuntos.length;
    const registro: RegistroCalidad = vacio ? null : {
      observacion, adjuntos: m.adjuntos.slice(), registradoPor: this.nombreUsuario(), fechaRegistro: new Date().toISOString()
    };
    this.aplicarRegistro(m, m.valor, registro, this.adjQuitados.slice());
  }

  solicitarQuitarRegistro(): void {
    const m = this.modal;
    if (!m || m.soloLectura) { return; }
    this.abrirConfirmacion({
      titulo: 'Quitar registro',
      mensaje: `Se borran el cumplimiento, la observación y los archivos adjuntos del ${m.fechaTexto}.`,
      textoBoton: 'Quitar registro',
      tipo: 'peligro',
      pedirComentario: false,
      accion: () => {
        const r = this.registroDe(m.actividad, m.dia);
        this.aplicarRegistro(m, 'P', null, (r ? r.adjuntos || [] : []).concat(this.adjNuevos));
      }
    });
  }

  /** Deja el registro en el día y guarda. Los archivos se borran recién cuando quedó guardado; si falla, todo vuelve atrás. */
  private aplicarRegistro(m: ModalRegistro, valor: EstadoDia, registro: RegistroCalidad, borrar: AdjuntoRegistro[]): void {
    const a = m.actividad;
    const valorAntes = a.dias[m.dia];
    const registroAntes = this.registroDe(a, m.dia);
    const poner = (v: EstadoDia, r: RegistroCalidad) => {
      a.dias[m.dia] = v;
      if (!a.registros) { a.registros = {}; }
      if (r) { a.registros[m.dia] = r; } else { delete a.registros[m.dia]; }
    };
    poner(valor, registro);
    this.errorModal = '';
    this.guardandoRegistro = true;
    this.guardarPrograma(m.programa).then(ok => {
      if (ok) {
        borrar.forEach(x => borrarAdjunto(x));
        this.programasChange.emit(this.programas);
        if (this.modal === m) { this.cerrarRegistro(); }
        return;
      }
      poner(valorAntes, registroAntes);
      if (this.modal === m) {
        this.guardandoRegistro = false;
        this.errorModal = 'No se pudo guardar el registro. Inténtalo de nuevo.';
      }
    });
  }

  seleccionarArchivos(ev: any): void {
    const input = ev && ev.target;
    const elegidos: File[] = input && input.files ? Array.prototype.slice.call(input.files) : [];
    if (input) { input.value = ''; }   // permite volver a elegir el mismo archivo
    const m = this.modal;
    if (!m || m.soloLectura || this.subiendo || this.guardandoRegistro || !elegidos.length) { return; }

    const errores: string[] = [];
    const archivos = elegidos.filter(f => {
      if (f.size <= TAMANO_MAXIMO_ADJUNTO) { return true; }
      errores.push(`"${f.name}" pesa más de 20 MB.`);
      return false;
    });
    this.errorModal = errores.join(' ');
    if (!archivos.length) { return; }

    const base = `programas/${COLECCION_PROGRAMA}/${this.idSubProyecto}/${m.programa.mes}/${m.dia}/`;
    this.subiendo = archivos.length;
    let cadena: Promise<any> = Promise.resolve();
    archivos.forEach((archivo, i) => {
      cadena = cadena.then(() => {
        if (this.modal !== m) { return null; }   // se cerró el popup
        const avance = (pct: number) => this.zone.run(() => {
          if (this.modal === m) { this.textoSubida = `Subiendo ${i + 1} de ${archivos.length}... ${Math.round(pct || 0)}%`; }
        });
        avance(0);
        // Carpeta propia por archivo: dos con el mismo nombre no se pisan
        const carpeta = base + Date.now().toString(36) + Math.random().toString(36).substr(2, 5);
        return subirAdjunto(carpeta, archivo, avance).then((x: AdjuntoRegistro) => this.zone.run(() => {
          if (this.modal !== m) { borrarAdjunto(x); return; }
          const adjunto: AdjuntoRegistro = {
            nombre: x.nombre || archivo.name, url: x.url || '', path: x.path || '', tipo: x.tipo || '', tamano: x.tamano || archivo.size
          };
          m.adjuntos.push(adjunto);
          this.adjNuevos.push(adjunto);
        }));
      }).catch((err: any) => {
        console.error('[programa-calidad] adjunto', err);
        const codigo = String((err && (err.code || err.message)) || '');
        errores.push(/unauthorized|permission/i.test(codigo)
          ? `Firebase Storage no dio permiso para subir "${archivo.name}" (revisa las reglas de Storage).`
          : `No se pudo subir "${archivo.name}"${codigo ? ' (' + codigo + ')' : ''}.`);
      });
    });
    cadena.then(() => this.zone.run(() => {
      if (this.modal !== m) { return; }
      this.subiendo = 0;
      this.textoSubida = '';
      this.errorModal = errores.join(' ');
    }));
  }

  quitarAdjunto(adjunto: AdjuntoRegistro): void {
    const m = this.modal;
    if (!m || m.soloLectura || this.guardandoRegistro) { return; }
    m.adjuntos = m.adjuntos.filter(x => x !== adjunto);
    const i = this.adjNuevos.indexOf(adjunto);
    if (i >= 0) {
      this.adjNuevos.splice(i, 1);
      borrarAdjunto(adjunto);           // recién subido: se borra al tiro
    } else {
      this.adjQuitados.push(adjunto);   // ya guardado: se borra al guardar
    }
  }

  iconoArchivo(adjunto: AdjuntoRegistro): string {
    const n = (adjunto.nombre || '').toLowerCase();
    if (/\.pdf$/.test(n)) { return 'fa-file-pdf-o'; }
    if (/\.(xlsx?|xlsm|csv)$/.test(n)) { return 'fa-file-excel-o'; }
    if (/\.(docx?|rtf|odt)$/.test(n)) { return 'fa-file-word-o'; }
    if (/\.(pptx?)$/.test(n)) { return 'fa-file-powerpoint-o'; }
    if (/\.(png|jpe?g|gif|bmp|webp|heic)$/.test(n)) { return 'fa-file-image-o'; }
    if (/\.(zip|rar|7z)$/.test(n)) { return 'fa-file-archive-o'; }
    return 'fa-file-o';
  }

  tamanoTexto(bytes: number): string {
    if (!bytes) { return ''; }
    if (bytes < 1024 * 1024) { return Math.max(1, Math.round(bytes / 1024)) + ' KB'; }
    return String(Math.round(bytes / 1024 / 1024 * 10) / 10).replace('.', ',') + ' MB';
  }

  /** Marca como programados todos los días hábiles vacíos (L-V, sin feriados). */
  programarHabiles(actividad: ActividadCalidad): void {
    if (!this.puedeEditarEstructura) { return; }
    this.dias.forEach(d => {
      if (!d.finDeSemana && !this.esFeriado(d.numero) && !actividad.dias[d.numero]) {
        actividad.dias[d.numero] = 'P';
      }
    });
    this.notificar();
  }

  // ===== Feriados =====

  esFeriado(dia: number): boolean {
    return !!this.programaActual && this.programaActual.feriados.indexOf(dia) >= 0;
  }

  toggleFeriado(dia: number): void {
    if (!this.puedeEditarEstructura) { return; }
    const f = this.programaActual.feriados;
    const i = f.indexOf(dia);
    if (i >= 0) { f.splice(i, 1); } else { f.push(dia); f.sort((x, y) => x - y); }
    this.notificar();
  }

  // ===== Pintado de celdas (clic o arrastre) =====

  iniciarPintado(ev: MouseEvent, actividad: ActividadCalidad, dia: number, codigo: string): void {
    if (ev.button !== 0 || !this.celdaClicable(actividad, dia)) { return; }
    ev.preventDefault();
    // Validado: registrar. Con registro ya hecho: ver el detalle.
    if (!this.puedeEditarEstructura || this.registroDe(actividad, dia)) { this.abrirRegistro(actividad, dia, codigo); return; }
    const actual = actividad.dias[dia] || '';
    this.valorArrastre = actual === this.herramienta ? '' : this.herramienta;
    this.pintando = true;
    this.aplicar(actividad, dia);
  }

  continuarPintado(actividad: ActividadCalidad, dia: number): void {
    if (this.pintando) { this.aplicar(actividad, dia); }
  }

  @HostListener('document:mouseup')
  terminarPintado(): void {
    if (!this.pintando) { return; }
    this.pintando = false;
    this.notificar();
  }

  celdaClicable(actividad: ActividadCalidad, dia: number): boolean {
    const v = actividad.dias[dia] || '';
    if (this.puedeEditarEstructura) { return true; }
    if (this.enControl) { return this.puedeMarcar(v); }
    return !!this.registroDe(actividad, dia);   // solo ver
  }

  tituloDia(actividad: ActividadCalidad, dia: number): string {
    const v = actividad.dias[dia];
    if (!v) { return ''; }
    const textos: { [valor: string]: string } = { 'P': 'Programado', '1': 'Cumplida (100%)', 'NR': 'No realizada (0%)', 'NA': 'No aplica' };
    let t = textos[v] || '';
    const n = this.adjuntosDia(actividad, dia);
    if (n) { t += ' · ' + n + (n === 1 ? ' adjunto' : ' adjuntos'); }
    if (this.enControl && v !== 'NA') { t += v === 'P' ? ' — clic para registrar' : ' — clic para ver o editar'; }
    else if (this.registroDe(actividad, dia)) { t += ' — clic para ver el detalle'; }
    return t;
  }

  private aplicar(actividad: ActividadCalidad, dia: number): void {
    if (!this.puedeMarcar(actividad.dias[dia] || '')) { return; }
    // Programa reabierto: los días con registro no se tocan, para no dejar archivos sueltos
    if (this.registroDe(actividad, dia)) { return; }
    if (this.valorArrastre) {
      actividad.dias[dia] = this.valorArrastre;
    } else {
      delete actividad.dias[dia];
    }
  }

  // ===== Cálculos =====

  resumenActividad(actividad: ActividadCalidad): ResumenCalidad {
    const r: ResumenCalidad = { programadas: 0, cumplidas: 0, noRealizadas: 0 };
    this.dias.forEach(d => {
      const v = actividad.dias[d.numero];
      if (v === 'P' || v === '1' || v === 'NR') { r.programadas++; }
      if (v === '1') { r.cumplidas++; }
      if (v === 'NR') { r.noRealizadas++; }
    });
    return r;
  }

  resumenGrupo(grupo: GrupoCalidad): ResumenCalidad {
    return this.sumar(grupo.actividades.map(a => this.resumenActividad(a)));
  }

  resumenTotal(): ResumenCalidad {
    if (!this.programaActual) { return { programadas: 0, cumplidas: 0, noRealizadas: 0 }; }
    return this.sumar(this.programaActual.grupos.map(g => this.resumenGrupo(g)));
  }

  pct(valor: number, base: number): string {
    return base ? Math.round(valor * 100 / base) + '%' : 'NA';
  }

  pctNum(valor: number, r: ResumenCalidad): number {
    return r.programadas ? Math.round(valor * 100 / r.programadas) : null;
  }

  /** Sin frecuencia fija: se muestra en verde, como en el Programa SSO. */
  esSegunNecesidad(actividad: ActividadCalidad): boolean {
    return ['DIARIO', 'SEMANAL', 'MENSUAL'].indexOf(actividad.frecuencia) < 0;
  }

  etiquetaFrecuencia(frecuencia: string): string {
    if (!frecuencia) { return '—'; }
    if (frecuencia === 'SEGÚN EETT') { return 'Según EETT'; }
    return frecuencia.charAt(0).toUpperCase() + frecuencia.slice(1).toLowerCase();
  }

  claseMarca(actividad: ActividadCalidad, dia: number): string {
    const v = actividad.dias[dia];
    if (v === 'NA') { return 'm-na'; }
    return (this.esSegunNecesidad(actividad) ? 'm-verde' : 'm-azul') + (v === '1' ? ' hecho' : (v === 'NR' ? ' nohecho' : ''));
  }

  get textoGuardado(): string {
    switch (this.estadoGuardado) {
      case 'pendiente':
      case 'guardando': return 'Guardando...';
      case 'guardado': return 'Guardado';
      case 'error': return 'Error al guardar';
      default: return '';
    }
  }

  textoEstado(fase: FasePrograma): string {
    if (fase === 'pendiente') { return 'Pendiente de validación'; }
    if (fase === 'validado') { return 'Programa validado'; }
    return 'Borrador de programación';
  }

  /**
   * Resumen del mes (como el Programa SSO):
   * avance programado = programadas con fecha <= hoy / total; avance real = cumplidas / total;
   * promedio por ítem = promedio del % de cada gestión (que es el promedio de sus actividades).
   */
  avanceMes(): { programadas: number; cumplidas: number; hastaHoy: number; pctProgramado: number; pctReal: number; promedio: number } {
    const p = this.programaActual;
    const res = { programadas: 0, cumplidas: 0, hastaHoy: 0, pctProgramado: 0, pctReal: 0, promedio: null as number };
    if (!p) { return res; }

    const partes = p.mes.split('-');
    const claveP = Number(partes[0]) * 12 + Number(partes[1]);
    const ahora = new Date();
    const claveHoy = ahora.getFullYear() * 12 + ahora.getMonth() + 1;
    const limite = claveP < claveHoy ? 31 : (claveP > claveHoy ? 0 : ahora.getDate());

    let sumaGrupos = 0;
    let nGrupos = 0;
    p.grupos.forEach(g => {
      let sumaAct = 0;
      let nAct = 0;
      g.actividades.forEach(a => {
        const r = this.resumenActividad(a);
        res.programadas += r.programadas;
        res.cumplidas += r.cumplidas;
        if (r.programadas) { sumaAct += r.cumplidas * 100 / r.programadas; nAct++; }
        this.dias.forEach(d => {
          const v = a.dias[d.numero];
          if ((v === 'P' || v === '1' || v === 'NR') && d.numero <= limite) { res.hastaHoy++; }
        });
      });
      if (nAct) { sumaGrupos += sumaAct / nAct; nGrupos++; }
    });

    res.pctProgramado = res.programadas ? Math.round(res.hastaHoy * 100 / res.programadas) : 0;
    res.pctReal = res.programadas ? Math.round(res.cumplidas * 100 / res.programadas) : 0;
    res.promedio = nGrupos ? Math.round(sumaGrupos / nGrupos) : null;
    return res;
  }

  claseSemaforo(pct: number): string {
    if (pct === null || pct === undefined) { return 'pct-na'; }
    if (pct >= 90) { return 'pct-ok'; }
    if (pct >= 75) { return 'pct-medio'; }
    return 'pct-bajo';
  }

  nombreMes(mes: string): string {
    if (!mes) { return ''; }
    const partes = mes.split('-');
    return `${this.meses[Number(partes[1]) - 1]} ${partes[0]}`;
  }

  mesHoy(): string {
    const d = new Date();
    return `${d.getFullYear()}-${('0' + (d.getMonth() + 1)).slice(-2)}`;
  }

  notificar(): void {
    this.erroresProgramacion = [];
    this.programasChange.emit(this.programas);
    this.programarGuardado();
  }

  trackByIndex(index: number): number {
    return index;
  }

  // ===== Privados =====

  private nombreUsuario(): string {
    return (this.usuarioActual || '').trim() || 'Usuario';
  }

  private sumar(lista: ResumenCalidad[]): ResumenCalidad {
    return lista.reduce((t, r) => ({
      programadas: t.programadas + r.programadas,
      cumplidas: t.cumplidas + r.cumplidas,
      noRealizadas: t.noRealizadas + r.noRealizadas
    }), { programadas: 0, cumplidas: 0, noRealizadas: 0 });
  }

  private calcularDias(mes: string): DiaMes[] {
    const partes = mes.split('-');
    const anio = Number(partes[0]);
    const m = Number(partes[1]);
    const total = new Date(anio, m, 0).getDate();
    const ahora = new Date();
    const diaHoy = ahora.getFullYear() === anio && ahora.getMonth() + 1 === m ? ahora.getDate() : 0;
    const res: DiaMes[] = [];
    for (let d = 1; d <= total; d++) {
      const wd = new Date(anio, m - 1, d).getDay();
      res.push({ numero: d, letra: this.letras[wd], finDeSemana: wd === 0 || wd === 6, hoy: d === diaHoy });
    }
    return res;
  }

  /** Feriados de Chile del mes ('YYYY-MM'), con el mismo cálculo del Control de asistencia / Programa SSO. */
  private feriadosDelMes(mes: string): number[] {
    const partes = (mes || '').split('-');
    const anio = Number(partes[0]);
    const m = Number(partes[1]);
    const res: number[] = [];
    if (!anio || !m) { return res; }
    try {
      Object.keys(getFeriadosChile(anio) || {}).forEach(f => {
        const p = f.split('-');
        if (Number(p[0]) === m) {
          const dia = Number(p[1]);
          if (dia && res.indexOf(dia) < 0) { res.push(dia); }
        }
      });
    } catch (e) {
      console.error('[programa-calidad] feriados de Chile', e);
    }
    return res.sort((x, y) => x - y);
  }

  private actividadVacia(): ActividadCalidad {
    return { nombre: '', frecuencia: 'DIARIO', dias: {} };
  }

  private plantillaBase(): GrupoCalidad[] {
    const a = (nombre: string, frecuencia: string): ActividadCalidad => ({ nombre, frecuencia, dias: {} });
    return [
      {
        titulo: 'GESTIÓN OPERATIVA',
        actividades: [
          a('Programación diaria y avances', 'DIARIO'),
          a('Reunión instrucciones diarias', 'DIARIO'),
          a('PRE JOB - ART diaria', 'DIARIO'),
          a('Reunión diaria de planificación de obra', 'DIARIO')
        ]
      },
      {
        titulo: 'GESTIÓN DE VALIDACIÓN',
        actividades: [
          a('Seguimiento m3 depositados en vertedero', 'SEGÚN NECESIDADES'),
          a('Seguimiento m2 removidos', 'DIARIO'),
          a('Recepciones de Punch List', 'ENTREGA SECTOR'),
          a('Control de salida residuos', 'SEGÚN NECESIDADES'),
          a('Uso de agua industrial', 'MENSUAL'),
          a('Seguimiento cierre vertedero', 'SEGÚN EETT'),
          a('Seguimiento m2 cobertura área arqueológica', 'SEGÚN EETT')
        ]
      },
      {
        titulo: 'GESTIÓN ADMINISTRATIVA',
        actividades: [
          a('Informe término de turno', 'POR TURNO'),
          a('Informe mensual', 'MENSUAL'),
          a('Reunión de coordinación de obra', 'SEMANAL'),
          a('Reunión de contrato', 'POR TURNO'),
          a('Entrega documental a ITO', 'SEGÚN NECESIDADES'),
          a('Consolidación del Dossier de Calidad de Obra', 'SEGÚN NECESIDADES'),
          a('Planilla control documental', 'SEGÚN NECESIDADES')
        ]
      }
    ];
  }
}