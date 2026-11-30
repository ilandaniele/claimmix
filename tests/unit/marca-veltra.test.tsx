/**
 * Meta acepta «Marca by Empresa» si las páginas públicas dicen de quién es el producto: login,
 * privacidad y términos nombran a Veltra con el enlace a su sitio. También están los id que
 * enlazan el borrado de datos de Meta (`/privacy#meta`) y el anexo de la app propia (`/terms#app-propia`).
 */

import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/app/login/actions", () => ({ signInSso: vi.fn() }));
vi.mock("@/app/login/SignInForm", () => ({ SignInForm: () => null }));
vi.mock("@/lib/i18n/locale", () => ({ getServerLocale: async () => "es-AR" }));

import { metadata as raiz } from "@/app/layout";
import LoginPage, { metadata as login } from "@/app/login/page";
import PrivacyPage, { metadata as privacidad } from "@/app/privacy/page";
import TermsPage, { metadata as terminos } from "@/app/terms/page";
import { URL_DE_VELTRA } from "@/components/EnlaceVeltra";

afterEach(cleanup);

const enlaces = () => screen.getAllByRole("link", { name: "Veltra" });

describe("ClaimMix, un producto de Veltra", () => {
  it("el sitio de Veltra es el que Meta puede abrir", () => {
    expect(URL_DE_VELTRA).toBe("https://www.veltraoficial.com/");
  });

  it("el description del layout y de cada página pública lo dicen", () => {
    for (const m of [raiz, login, privacidad, terminos]) expect(m.description).toContain("un producto de Veltra");
  });

  it("/login lo dice con el enlace, en pestaña nueva y sin pasar el referrer", async () => {
    render(await LoginPage({ searchParams: Promise.resolve({}) }));

    expect(screen.getByText(/ClaimMix, un producto de/)).toBeInTheDocument();
    for (const a of enlaces()) {
      expect(a).toHaveAttribute("href", URL_DE_VELTRA);
      expect(a).toHaveAttribute("rel", "noopener noreferrer");
    }
  });

  it("/privacy lo dice donde se presenta el responsable y en el pie, y deja el contacto como estaba", () => {
    const { container } = render(<PrivacyPage />);

    expect(enlaces()).toHaveLength(2);
    expect(container.textContent).toContain("ClaimMix es un producto de Veltra");
    expect(container.textContent).toContain(`© ${new Date().getFullYear()} ClaimMix, un producto de Veltra`);
    expect(screen.getAllByRole("link", { name: /@/ })).toHaveLength(3);
  });

  it("/terms lo dice donde presenta el servicio", () => {
    const { container } = render(<TermsPage />);

    expect(enlaces()).toHaveLength(1);
    expect(container.textContent).toContain("ClaimMix, un producto de Veltra, es un servicio");
  });
});

describe("anchors que enlaza el código", () => {
  it("/privacy#meta cae en la sección de los proveedores, donde se nombra a Meta", () => {
    const { container } = render(<PrivacyPage />);

    expect(container.querySelector("section#meta")?.textContent).toContain("Meta Platforms");
  });

  it("/terms#app-propia existe", () => {
    const { container } = render(<TermsPage />);

    expect(container.querySelector("section#app-propia")).not.toBeNull();
  });
});
