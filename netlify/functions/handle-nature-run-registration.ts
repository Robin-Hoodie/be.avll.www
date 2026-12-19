import type { HandlerEvent } from "@netlify/functions";
import { parseError, ParseError } from "./utils/utils";
import {
  addMollieIdToNatureRunRegistration,
  createNatureRunRegistration,
  createPayment,
  getValidCouponCode,
  setCouponCodeIsUsed,
  sendNatureRunRegistrationEmail,
} from "./utils/nature-run";
import type { NatureRunRegistrationRaw } from "./types";

// Don't do thorough check
function parseRequestBody(body: string | null): NatureRunRegistrationRaw {
  if (!body) {
    throw new ParseError(400, "Body is required");
  }
  const bodyParsed = JSON.parse(body);
  if (typeof bodyParsed !== "object" || bodyParsed === null) {
    throw new ParseError(400, "Body is required to be an object");
  }
  return bodyParsed;
}

export async function handler(event: HandlerEvent) {
  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      body: "'POST' is the only accepted HTTP method for this endpoint",
    };
  }
  try {
    const { couponCode, ...natureRunRegistrationRaw } = parseRequestBody(
      event.body
    );
    // Validate before creating the registration, so an invalid code doesn't leave a registration behind
    const validCouponCode = await getValidCouponCode(
      couponCode,
      natureRunRegistrationRaw.natureRun
    );
    // Claim the code before creating the registration, so a free registration never exists while its code is still usable
    if (validCouponCode) {
      await setCouponCodeIsUsed(validCouponCode.id, true);
    }
    let natureRunRegistration;
    try {
      natureRunRegistration = await createNatureRunRegistration({
        ...natureRunRegistrationRaw,
        // Never trust these values from the client
        isPaid: false,
        mollieId: null,
        // Only sent when used, so registrations without a code don't depend on the Strapi field existing
        ...(validCouponCode
          ? { couponCode: validCouponCode.attributes.code }
          : {}),
      });
    } catch (error) {
      // Release the code again, as no registration was created with it
      if (validCouponCode) {
        await setCouponCodeIsUsed(validCouponCode.id, false).catch(
          (releaseError) =>
            console.error(
              `Could not release coupon code with id ${validCouponCode.id}`,
              releaseError
            )
        );
      }
      throw error;
    }
    const { redirectUrl, mollieId } = await createPayment(
      natureRunRegistration
    );
    if (mollieId) {
      await addMollieIdToNatureRunRegistration(
        natureRunRegistration.id,
        mollieId
      );
    } else {
      await sendNatureRunRegistrationEmail(natureRunRegistration);
    }
    return {
      statusCode: 200,
      body: JSON.stringify({
        redirectUrl,
      }),
    };
  } catch (error) {
    console.error(
      "Something went wrong when processing a registration the nature run",
      error
    );
    return parseError(error);
  }
}
